package com.example

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import com.example.core.XlsxExporter
import com.example.data.VaultRepository
import com.example.fingerprint.FingerprintGenerator
import com.example.model.CountryCode
import com.example.model.VaultRecord
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class MetaTaskRobolectricTest {

  @get:Rule
  val composeRule = createAndroidComposeRule<MainActivity>()

  @Test
  fun `main screen renders dark glassmorphism controls and 4 tab grid`() {
    composeRule.waitForIdle()
    composeRule.onNodeWithText("MetaTask Matrix").assertIsDisplayed()
    composeRule.onNodeWithTag("country_chip_US").assertIsDisplayed()
    composeRule.onNodeWithTag("country_chip_CA").assertIsDisplayed()
    composeRule.onNodeWithTag("country_chip_BD").assertIsDisplayed()
    composeRule.onNodeWithTag("country_chip_JP").assertIsDisplayed()
    composeRule.onNodeWithTag("account_password_input").assertIsDisplayed()
    composeRule.onNodeWithTag("bulk_emails_input").assertIsDisplayed()
    composeRule.onNodeWithTag("start_all_button").assertIsDisplayed()
    composeRule.onNodeWithTag("download_xlsx_button").assertIsDisplayed()
    composeRule.onNodeWithTag("delete_vault_button").assertIsDisplayed()

    composeRule.onNodeWithTag("tab_card_T1").assertIsDisplayed()
    composeRule.onNodeWithTag("tab_card_T2").assertIsDisplayed()
    composeRule.onNodeWithTag("tab_card_T3").assertIsDisplayed()
    composeRule.onNodeWithTag("tab_card_T4").assertIsDisplayed()
  }

  @Test
  fun `zoom button opens overlay and exits back to grid`() {
    composeRule.waitForIdle()
    composeRule.onNodeWithTag("tab_T1_zoom").performClick()
    composeRule.waitForIdle()
    composeRule.onNodeWithTag("close_zoom_button").assertIsDisplayed()
    composeRule.onNodeWithTag("close_zoom_button").performClick()
    composeRule.waitForIdle()
    composeRule.onNodeWithTag("tab_card_T2").assertIsDisplayed()
  }

  @Test
  fun `content engine asset preserves all screens and skip-and-rotate guards`() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val js = context.assets.open("meta_content_engine.js").bufferedReader().use { it.readText() }
    val spoof = context.assets.open("fingerprint_spoof.js").bufferedReader().use { it.readText() }

    val requiredScreens =
      listOf(
        "LOGIN_EMAIL",
        "ENTER_SIGNUP_CODE",
        "CHOOSE_LOGIN_WAY",
        "CONFIRM_ACCOUNT_CODE",
        "CREATE_NEW_PASSWORD",
        "MUSE_WAITLIST",
        "TWO_FACTOR_INTRO",
        "TWO_FACTOR_METHOD",
        "TWO_FACTOR_QR_KEY",
        "TWO_FACTOR_DEVICE_NAME",
        "TWO_FACTOR_ENTER_CODE",
        "TWO_FACTOR_DONE",
        "CONTACT_INFO",
        "ADD_MOBILE_NUMBER",
        "EMAIL_DETAIL",
        "DELETE_EMAIL_CONFIRM",
        "REENTER_PASSWORD",
      )
    for (screen in requiredScreens) {
      assertTrue("Missing screen classifier: $screen", js.contains(screen))
    }

    assertTrue(js.contains("too many attempts"))
    assertTrue(js.contains("hasVisibleRedErrorText"))
    assertTrue(js.contains("skipAndRotate"))
    assertTrue(js.contains("MISSING_TRY_ANOTHER_WAY"))
    assertTrue(js.contains("RED_ERROR_AFTER_TRY_ANOTHER_WAY"))

    assertTrue(spoof.contains("__applyMetaTaskFingerprint"))
    assertTrue(spoof.contains("HTMLCanvasElement.prototype.toDataURL"))
    assertTrue(spoof.contains("WebGLRenderingContext"))
  }

  @Test
  fun `twenty iteration full pipeline persistence, blacklist, and xlsx export stress test`() = runBlocking {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val repo = VaultRepository(context)
    repo.clearVault()

    val generator = FingerprintGenerator(repo)
    val usedMacs = HashSet<String>()
    val usedIds = HashSet<String>()

    var prevFp = generator.generateFreshFingerprint(CountryCode.US)
    usedMacs.add(prevFp.macAddress)
    usedIds.add(prevFp.id)

    repeat(20) { runIdx ->
      val country = CountryCode.entries[runIdx % CountryCode.entries.size]
      val freshFp = generator.generateFreshFingerprint(country = country, blacklistPrevious = prevFp)
      assertFalse(usedMacs.contains(freshFp.macAddress))
      assertFalse(usedIds.contains(freshFp.id))
      usedMacs.add(freshFp.macAddress)
      usedIds.add(freshFp.id)
      prevFp = freshFp

      val status =
        when {
          runIdx % 5 == 0 -> "Skipped"
          else -> "Completed"
        }

      repo.addVaultRecord(
        VaultRecord(
          email = "acct_${runIdx + 1}@mailto.plus",
          password = "Pass#${runIdx + 1}",
          country = "${country.countryName} (${country.dialCode})",
          dialCode = country.dialCode,
          phone = "${country.dialCode}555000${runIdx.toString().padStart(2, '0')}",
          twoFactorStatus = if (status == "Completed") "ON (Authenticator App)" else "Skipped",
          twoFactorSecret = if (status == "Completed") "ODIGXMX56QXDYDZM" else "",
          deviceName = "OJANTHA",
          emailDeletedStatus = if (status == "Completed") "Deleted" else "No",
          status = status,
          error = if (status == "Skipped") "Too many attempts. Try again later." else "",
          timestamp = "2026-12-17T00:00:00.000Z",
          macUsed = freshFp.macAddress,
        ),
      )

      val saved = repo.getAllVaultRecords()
      assertEquals(runIdx + 1, saved.size)

      val xlsx = XlsxExporter.buildWorkbookBytes(saved)
      assertTrue("XLSX output invalid at run ${runIdx + 1}", xlsx.size > 300)
    }

    assertEquals(20, repo.getAllVaultRecords().size)
    assertTrue(repo.getBlacklistCount() >= 20)
    repo.clearVault()
    assertEquals(0, repo.getAllVaultRecords().size)
  }
}
