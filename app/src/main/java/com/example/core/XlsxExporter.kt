package com.example.core

import com.example.model.VaultRecord
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.util.Calendar
import java.util.zip.CRC32
import kotlin.math.max
import kotlin.math.min

/**
 * Self-contained OOXML (.xlsx) Writer matching xlsx.js output format and column schema.
 * Generates genuine PKZIP (Store / method 0) .xlsx files readable by Excel, Google Sheets,
 * LibreOffice Calc, and WPS Office.
 */
object XlsxExporter {

  private data class ZipEntryData(
    val name: String,
    val data: ByteArray,
  )

  fun columnIndexToLetter(idx: Int): String {
    var n = idx + 1
    val out = StringBuilder()
    while (n > 0) {
      val rem = (n - 1) % 26
      out.insert(0, ('A'.code + rem).toChar())
      n = (n - 1) / 26
    }
    return out.toString()
  }

  fun escapeXml(value: Any?): String {
    return (value?.toString() ?: "")
      .replace("&", "&amp;")
      .replace("<", "&lt;")
      .replace(">", "&gt;")
      .replace("\"", "&quot;")
      .replace("'", "&apos;")
  }

  fun buildWorkbookBytes(records: List<VaultRecord>): ByteArray {
    val headers =
      listOf(
        "#",
        "Email",
        "Password",
        "Country",
        "Phone",
        "2FA Status",
        "2FA Secret",
        "Email Deleted",
        "Status",
        "Error",
        "Timestamp",
      )

    val dataRows: List<List<Any>> =
      records.mapIndexed { idx, r ->
        listOf(
          idx + 1,
          r.email,
          r.password,
          r.country,
          r.phone,
          r.twoFactorStatus,
          r.twoFactorSecret,
          r.emailDeletedStatus,
          r.status,
          r.error,
          r.timestamp,
        )
      }

    val sheetXml = buildWorksheetXml(headers, dataRows)
    val contentTypesXml =
      """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
        """<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">""" +
        """<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>""" +
        """<Default Extension="xml" ContentType="application/xml"/>""" +
        """<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>""" +
        """<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>""" +
        """<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>""" +
        """</Types>"""

    val rootRelsXml =
      """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
        """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">""" +
        """<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>""" +
        """</Relationships>"""

    val workbookXml =
      """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
        """<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/workbook" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">""" +
        """<sheets><sheet name="Accounts" sheetId="1" r:id="rId1"/></sheets>""" +
        """</workbook>"""

    val workbookRelsXml =
      """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
        """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">""" +
        """<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>""" +
        """<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>""" +
        """</Relationships>"""

    val stylesXml =
      """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
        """<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">""" +
        """<fonts count="2">""" +
        """<font><sz val="11"/><name val="Calibri"/></font>""" +
        """<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>""" +
        """</fonts>""" +
        """<fills count="3">""" +
        """<fill><patternFill patternType="none"/></fill>""" +
        """<fill><patternFill patternType="gray125"/></fill>""" +
        """<fill><patternFill patternType="solid"><fgColor rgb="FF16A34A"/></patternFill></fill>""" +
        """</fills>""" +
        """<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>""" +
        """<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>""" +
        """<cellXfs count="2">""" +
        """<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>""" +
        """<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>""" +
        """</cellXfs>""" +
        """</styleSheet>"""

    val utf8 = StandardCharsets.UTF_8
    val files =
      listOf(
        ZipEntryData("[Content_Types].xml", contentTypesXml.toByteArray(utf8)),
        ZipEntryData("_rels/.rels", rootRelsXml.toByteArray(utf8)),
        ZipEntryData("xl/workbook.xml", workbookXml.toByteArray(utf8)),
        ZipEntryData("xl/_rels/workbook.xml.rels", workbookRelsXml.toByteArray(utf8)),
        ZipEntryData("xl/styles.xml", stylesXml.toByteArray(utf8)),
        ZipEntryData("xl/worksheets/sheet1.xml", sheetXml.toByteArray(utf8)),
      )

    return buildZipArchive(files)
  }

  private fun buildWorksheetXml(
    headers: List<String>,
    dataRows: List<List<Any>>,
  ): String {
    val colWidths =
      headers.indices.map { colIdx ->
        var maxLen = headers[colIdx].length
        for (row in dataRows) {
          val len = row.getOrNull(colIdx)?.toString()?.length ?: 0
          if (len > maxLen) maxLen = len
        }
        min(max(maxLen + 4, 10), 48)
      }

    val colsXml =
      "<cols>" +
        colWidths.mapIndexed { i, w ->
          "<col min=\"${i + 1}\" max=\"${i + 1}\" width=\"$w\" customWidth=\"1\"/>"
        }.joinToString("") +
        "</cols>"

    val allRows = listOf(headers) + dataRows
    val rowsXml =
      allRows.mapIndexed { rowIdx, row ->
        val rNum = rowIdx + 1
        val isHeader = rowIdx == 0
        val cellsXml =
          row.mapIndexed { colIdx, cell ->
            val ref = "${columnIndexToLetter(colIdx)}$rNum"
            val styleAttr = if (isHeader) " s=\"1\"" else ""
            if (!isHeader && cell is Number) {
              "<c r=\"$ref\"$styleAttr><v>$cell</v></c>"
            } else {
              "<c r=\"$ref\" t=\"inlineStr\"$styleAttr><is><t>${escapeXml(cell)}</t></is></c>"
            }
          }.joinToString("")
        "<row r=\"$rNum\">$cellsXml</row>"
      }.joinToString("")

    return """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>""" +
      """<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">""" +
      colsXml +
      """<sheetData>$rowsXml</sheetData>""" +
      """</worksheet>"""
  }

  private fun buildZipArchive(files: List<ZipEntryData>): ByteArray {
    val cal = Calendar.getInstance()
    val dosTime =
      ((cal.get(Calendar.HOUR_OF_DAY) and 0x1F) shl 11) or
        ((cal.get(Calendar.MINUTE) and 0x3F) shl 5) or
        ((cal.get(Calendar.SECOND) shr 1) and 0x1F)
    val dosDate =
      (((max(1980, cal.get(Calendar.YEAR)) - 1980) and 0x7F) shl 9) or
        (((cal.get(Calendar.MONTH) + 1) and 0x0F) shl 5) or
        (cal.get(Calendar.DAY_OF_MONTH) and 0x1F)

    val out = ByteArrayOutputStream()
    val centralHeaders = mutableListOf<ByteArray>()
    var offset = 0

    for (file in files) {
      val nameBytes = file.name.toByteArray(StandardCharsets.UTF_8)
      val dataBytes = file.data
      val crc = CRC32().apply { update(dataBytes) }.value.toInt()
      val size = dataBytes.size

      val localHeader =
        ByteBuffer.allocate(30 + nameBytes.size)
          .order(ByteOrder.LITTLE_ENDIAN)
          .apply {
            putInt(0x04034B50)
            putShort(20)
            putShort(0x0800) // UTF-8
            putShort(0) // Store
            putShort(dosTime.toShort())
            putShort(dosDate.toShort())
            putInt(crc)
            putInt(size)
            putInt(size)
            putShort(nameBytes.size.toShort())
            putShort(0)
            put(nameBytes)
          }
          .array()

      out.write(localHeader)
      out.write(dataBytes)

      val centralHeader =
        ByteBuffer.allocate(46 + nameBytes.size)
          .order(ByteOrder.LITTLE_ENDIAN)
          .apply {
            putInt(0x02014B50)
            putShort(20)
            putShort(20)
            putShort(0x0800)
            putShort(0)
            putShort(dosTime.toShort())
            putShort(dosDate.toShort())
            putInt(crc)
            putInt(size)
            putInt(size)
            putShort(nameBytes.size.toShort())
            putShort(0)
            putShort(0)
            putShort(0)
            putShort(0)
            putInt(0)
            putInt(offset)
            put(nameBytes)
          }
          .array()

      centralHeaders.add(centralHeader)
      offset += localHeader.size + dataBytes.size
    }

    var centralSize = 0
    for (ch in centralHeaders) {
      out.write(ch)
      centralSize += ch.size
    }

    val eocd =
      ByteBuffer.allocate(22)
        .order(ByteOrder.LITTLE_ENDIAN)
        .apply {
          putInt(0x06054B50)
          putShort(0)
          putShort(0)
          putShort(files.size.toShort())
          putShort(files.size.toShort())
          putInt(centralSize)
          putInt(offset)
          putShort(0)
        }
        .array()

    out.write(eocd)
    return out.toByteArray()
  }
}
