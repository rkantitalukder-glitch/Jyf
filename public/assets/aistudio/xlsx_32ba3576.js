/**
 * Meta AI Auto Task — Self-Contained OOXML (.xlsx) Writer
 *
 * Exposes a SheetJS-compatible API (`XLSX.utils.json_to_sheet`,
 * `XLSX.utils.book_new`, `XLSX.utils.book_append_sheet`, `XLSX.write`, `XLSX.writeFile`)
 * with zero external dependencies and strict Chrome MV3 CSP compliance.
 *
 * Generates genuine ZIP-archived Office Open XML spreadsheets (.xlsx)
 * readable by Microsoft Excel, Google Sheets, LibreOffice Calc, and WPS Office.
 */

((rootFactory) => {
  const api = rootFactory();
  if (typeof window !== 'undefined') {
    window.XLSX = api;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.XLSX = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(() => {
  'use strict';

  const textEncoder = new TextEncoder();

  // Precompute IEEE 802.3 CRC-32 lookup table
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function escapeXml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function columnIndexToLetter(idx) {
    let n = idx + 1;
    let out = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  }

  /**
   * Builds a valid PKZIP (Store / method 0) archive from `{ name, data: Uint8Array }[]`.
   */
  function buildZipArchive(files) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    const now = new Date();
    const dosTime =
      ((now.getHours() & 0x1f) << 11) |
      ((now.getMinutes() & 0x3f) << 5) |
      ((now.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
      (((now.getMonth() + 1) & 0x0f) << 5) |
      (now.getDate() & 0x1f);

    for (const file of files) {
      const nameBytes = textEncoder.encode(file.name);
      const dataBytes = file.data instanceof Uint8Array ? file.data : textEncoder.encode(String(file.data));
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      // Local file header (30 bytes + name)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true); // Signature
      lv.setUint16(4, 20, true); // Version needed
      lv.setUint16(6, 0x0800, true); // UTF-8 flag
      lv.setUint16(8, 0, true); // Compression: Store (0)
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true); // Extra len
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, dataBytes);

      // Central directory header (46 bytes + name)
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);

      centralParts.push(centralHeader);
      offset += localHeader.length + dataBytes.length;
    }

    const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let cursor = 0;
    for (const part of localParts) {
      out.set(part, cursor);
      cursor += part.length;
    }
    for (const part of centralParts) {
      out.set(part, cursor);
      cursor += part.length;
    }
    out.set(eocd, cursor);
    return out;
  }

  function jsonToSheet(rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return { headers: [], rows: [] };
    }
    const headerSet = new Set();
    for (const row of rows) {
      if (row && typeof row === 'object') {
        for (const key of Object.keys(row)) {
          headerSet.add(key);
        }
      }
    }
    const headers = Array.from(headerSet);
    const matrix = rows.map((row) => headers.map((h) => (row && row[h] !== undefined ? row[h] : '')));
    return { headers, rows: matrix };
  }

  function bookNew() {
    return { SheetNames: [], Sheets: {} };
  }

  function bookAppendSheet(wb, ws, name = 'Sheet1') {
    const safeName = String(name || 'Sheet1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31);
    wb.SheetNames.push(safeName);
    wb.Sheets[safeName] = ws;
  }

  function buildWorksheetXml(ws) {
    const headers = ws.headers || [];
    const dataRows = ws.rows || [];
    const allRows = headers.length > 0 ? [headers, ...dataRows] : dataRows;

    // Calculate column widths
    const colWidths = headers.map((h, colIdx) => {
      let maxLen = String(h).length;
      for (const r of dataRows) {
        const len = String(r[colIdx] ?? '').length;
        if (len > maxLen) maxLen = len;
      }
      return Math.min(Math.max(maxLen + 4, 10), 48);
    });

    const colsXml =
      colWidths.length > 0
        ? `<cols>${colWidths
            .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
            .join('')}</cols>`
        : '';

    const rowsXml = allRows
      .map((row, rowIdx) => {
        const rNum = rowIdx + 1;
        const isHeader = rowIdx === 0 && headers.length > 0;
        const cellsXml = row
          .map((cell, colIdx) => {
            const ref = `${columnIndexToLetter(colIdx)}${rNum}`;
            const styleAttr = isHeader ? ' s="1"' : '';
            if (typeof cell === 'number' && Number.isFinite(cell) && !isHeader) {
              return `<c r="${ref}"${styleAttr}><v>${cell}</v></c>`;
            }
            const strVal = escapeXml(cell);
            return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${strVal}</t></is></c>`;
          })
          .join('');
        return `<row r="${rNum}">${cellsXml}</row>`;
      })
      .join('');

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      colsXml +
      `<sheetData>${rowsXml}</sheetData>` +
      `</worksheet>`
    );
  }

  function writeWorkbookToBytes(wb) {
    const sheetNames = wb.SheetNames.length > 0 ? wb.SheetNames : ['Sheet1'];

    const contentTypesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      sheetNames
        .map(
          (_n, idx) =>
            `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join('') +
      `</Types>`;

    const rootRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`;

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/workbook" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>` +
      sheetNames
        .map(
          (name, idx) =>
            `<sheet name="${escapeXml(name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
        )
        .join('') +
      `</sheets>` +
      `</workbook>`;

    const workbookRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheetNames
        .map(
          (_n, idx) =>
            `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
        )
        .join('') +
      `<Relationship Id="rId${sheetNames.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`;

    const stylesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="11"/><name val="Calibri"/></font>` +
      `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
      `</fonts>` +
      `<fills count="3">` +
      `<fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF16A34A"/></patternFill></fill>` +
      `</fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="2">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
      `</cellXfs>` +
      `</styleSheet>`;

    const files = [
      { name: '[Content_Types].xml', data: textEncoder.encode(contentTypesXml) },
      { name: '_rels/.rels', data: textEncoder.encode(rootRelsXml) },
      { name: 'xl/workbook.xml', data: textEncoder.encode(workbookXml) },
      { name: 'xl/_rels/workbook.xml.rels', data: textEncoder.encode(workbookRelsXml) },
      { name: 'xl/styles.xml', data: textEncoder.encode(stylesXml) }
    ];

    sheetNames.forEach((name, idx) => {
      const ws = wb.Sheets[name] || { headers: [], rows: [] };
      files.push({
        name: `xl/worksheets/sheet${idx + 1}.xml`,
        data: textEncoder.encode(buildWorksheetXml(ws))
      });
    });

    return buildZipArchive(files);
  }

  function write(wb, opts = {}) {
    const bytes = writeWorkbookToBytes(wb);
    if (opts.type === 'array' || opts.type === 'uint8') {
      return bytes;
    }
    return bytes;
  }

  function writeFile(wb, filename = 'export.xlsx') {
    const bytes = writeWorkbookToBytes(wb);
    if (typeof document === 'undefined') {
      return bytes;
    }
    const blob = new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 1000);
    return bytes;
  }

  return {
    utils: {
      json_to_sheet: jsonToSheet,
      book_new: bookNew,
      book_append_sheet: bookAppendSheet
    },
    write,
    writeFile,
    _buildZipArchive: buildZipArchive
  };
});
