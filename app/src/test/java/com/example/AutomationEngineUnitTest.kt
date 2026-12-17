package com.example

import com.example.core.BulkInputParser
import com.example.core.TempMailClient
import com.example.core.TotpGenerator
import com.example.core.XlsxExporter
import com.example.fingerprint.FingerprintGenerator
import com.example.model.CountryCode
import com.example.model.VaultRecord
import java.io.ByteArrayInputStream
import java.util.zip.ZipInputStream
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomationEngineUnitTest {

  @Test
  fun `bulk parser never auto-generates and parses all supported delimiters`() {
    assertTrue(BulkInputParser.parseBulkEntries("").isEmpty())
    assertTrue(BulkInputParser.parseBulkEntries("not-an-email\nfoo@").isEmpty())

    val raw =
      """
      UserOne@mailto.plus
      usertwo@mailto.plus|01712345678
      userthree@mailto.plus,4155551234
      USERONE@mailto.plus
      userfour@mailto.plus:09012345678
      """.trimIndent()

    val entries = BulkInputParser.parseBulkEntries(raw)
    assertEquals(4, entries.size)
    assertEquals("userone@mailto.plus", entries[0].email)
    assertEquals("", entries[0].customPhone)
    assertEquals("usertwo@mailto.plus", entries[1].email)
    assertEquals("01712345678", entries[1].customPhone)
    assertEquals("userthree@mailto.plus", entries[2].email)
    assertEquals("4155551234", entries[2].customPhone)
    assertEquals("userfour@mailto.plus", entries[3].email)
    assertEquals("09012345678", entries[3].customPhone)
  }

  @Test
  fun `phone formatter produces valid country dial codes and formats`() {
    val bd = BulkInputParser.formatPhoneForCountry(CountryCode.BD)
    assertEquals("+880", bd.dialCode)
    assertEquals(11, bd.localNumber.length)
    assertTrue(bd.fullNumber.startsWith("+880"))

    val us = BulkInputParser.formatPhoneForCountry(CountryCode.US)
    assertEquals("+1", us.dialCode)
    assertEquals(10, us.localNumber.length)

    val ca = BulkInputParser.formatPhoneForCountry(CountryCode.CA)
    assertEquals("+1", ca.dialCode)
    assertEquals(10, ca.localNumber.length)

    val jp = BulkInputParser.formatPhoneForCountry(CountryCode.JP)
    assertEquals("+81", jp.dialCode)
    assertEquals(11, jp.localNumber.length)
  }

  @Test
  fun `otp extractor finds exact 8-digit code and ignores dates`() {
    val html = "<div>Date: 20261217</div><p>Your confirmation code is <b>65127766</b></p>"
    assertEquals("65127766", TempMailClient.extractEightDigitOtp(subject = "Meta", htmlBody = html))

    val dateOnly = "Statement for 20261217 without otp"
    assertNull(TempMailClient.extractEightDigitOtp(textBody = dateOnly))
  }

  @Test
  fun `rfc 6238 totp generator matches standard test vector`() {
    // Base32("12345678901234567890") = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    // RFC 6238 TOTP-SHA1 at T=59s (step 1) -> 287082 (6-digit truncated from 94287082)
    val secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    val code = TotpGenerator.generateTotpCodeSync(secret, epochSeconds = 59L)
    assertEquals("287082", code)
  }

  @Test
  fun `fingerprint generator creates 20 unique blacklisted identities in 20-run loop`() = runBlocking {
    val gen = FingerprintGenerator(repository = null)
    val seenMacs = HashSet<String>()
    val seenIds = HashSet<String>()
    var previous = gen.generateFreshFingerprint(CountryCode.US)
    seenMacs.add(previous.macAddress)
    seenIds.add(previous.id)

    repeat(20) { idx ->
      val country = CountryCode.entries[idx % CountryCode.entries.size]
      val next = gen.generateFreshFingerprint(country = country, blacklistPrevious = previous)
      assertNotEquals(previous.macAddress, next.macAddress)
      assertNotEquals(previous.id, next.id)
      assertTrue(Regex("^([0-9A-F]{2}:){5}[0-9A-F]{2}$").matches(next.macAddress))
      // Locally administered unicast check: second hex nibble is 2, 6, A, or E
      assertTrue(next.macAddress[1] in setOf('2', '6', 'A', 'E'))
      assertFalse("Duplicate MAC generated on iteration $idx", seenMacs.contains(next.macAddress))
      assertFalse("Duplicate Device ID generated on iteration $idx", seenIds.contains(next.id))
      assertTrue(gen.isBlacklisted(previous))
      seenMacs.add(next.macAddress)
      seenIds.add(next.id)
      previous = next
    }
    assertEquals(21, seenMacs.size)
  }

  @Test
  fun `xlsx exporter writes valid zip with expected sheet and headers`() {
    val records =
      listOf(
        VaultRecord(
          email = "test@mailto.plus",
          password = "Secret123!",
          country = "United States (+1)",
          dialCode = "+1",
          phone = "+14155551234",
          twoFactorStatus = "ON (Authenticator App)",
          twoFactorSecret = "ODIGXMX56QXDYDZM",
          deviceName = "OJANTHA",
          emailDeletedStatus = "Deleted",
          status = "Completed",
          error = "",
          timestamp = "2026-12-17T00:00:00.000Z",
        ),
      )

    val bytes = XlsxExporter.buildWorkbookBytes(records)
    assertTrue(bytes.size > 200)
    // Check PKZIP magic header
    assertEquals(0x50.toByte(), bytes[0])
    assertEquals(0x4B.toByte(), bytes[1])

    val entries = mutableMapOf<String, String>()
    ZipInputStream(ByteArrayInputStream(bytes)).use { zis ->
      while (true) {
        val entry = zis.nextEntry ?: break
        entries[entry.name] = zis.readBytes().toString(Charsets.UTF_8)
      }
    }

    assertTrue(entries.containsKey("[Content_Types].xml"))
    assertTrue(entries.containsKey("xl/workbook.xml"))
    assertTrue(entries.containsKey("xl/worksheets/sheet1.xml"))
    val sheet = entries.getValue("xl/worksheets/sheet1.xml")
    assertTrue(sheet.contains("test@mailto.plus"))
    assertTrue(sheet.contains("ODIGXMX56QXDYDZM"))
    assertTrue(sheet.contains("2FA Secret"))
  }
}
