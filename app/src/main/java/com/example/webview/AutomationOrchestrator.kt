package com.example.webview

import android.content.Context
import com.example.core.BulkInputParser
import com.example.core.TempMailClient
import com.example.core.TotpGenerator
import com.example.data.VaultRepository
import com.example.fingerprint.FingerprintGenerator
import com.example.model.BulkEntry
import com.example.model.CountryCode
import com.example.model.LogEntry
import com.example.model.LogLevel
import com.example.model.TabState
import com.example.model.TabStatus
import com.example.model.VaultRecord
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.coroutines.cancellation.CancellationException
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

class AutomationOrchestrator(
  context: Context,
  private val repository: VaultRepository,
  private val fingerprintGenerator: FingerprintGenerator,
  private val tempMailClient: TempMailClient = TempMailClient(),
) {
  companion object {
    val ENTRY_URLS = listOf(
      "https://muse.ai/#weblink",
      "https://www.meta.ai/",
      "https://auth.meta.com/",
    )

    const val URL_TWO_FACTOR = "https://accountscenter.meta.com/password_and_security/two_factor"
    const val URL_LOGIN_SECURITY = "https://accountscenter.meta.com/password_and_security"
    const val URL_CONTACT_POINTS = "https://accountscenter.meta.com/youraccount/contact_points/"

    fun isMetaQuestUrl(url: String?): Boolean {
      val u = (url ?: "").lowercase()
      return u.contains("auth.meta.com/language") ||
        u.contains("meta.com/quest") ||
        u.contains("metaquest") ||
        Regex("^https://auth\\.meta\\.com/?(\\?|$|#)", RegexOption.IGNORE_CASE).containsMatchIn(u)
    }
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  val sessionIsolator = TabSessionIsolator(context)

  private val bridges: List<WebViewAutomationBridge> =
    List(4) { idx ->
      val fp = fingerprintGenerator.generateImmediateSync(CountryCode.US)
      WebViewAutomationBridge(context, idx, sessionIsolator, fp)
    }

  private val _tabStates =
    MutableStateFlow(
      List(4) { idx ->
        TabState(tabIndex = idx, fingerprint = bridges[idx].currentFingerprint)
      },
    )
  val tabStates: StateFlow<List<TabState>> = _tabStates.asStateFlow()

  private val _isRunning = MutableStateFlow(false)
  val isRunning: StateFlow<Boolean> = _isRunning.asStateFlow()

  private val _logs = MutableStateFlow<List<LogEntry>>(emptyList())
  val logs: StateFlow<List<LogEntry>> = _logs.asStateFlow()

  private val _blacklistCount = MutableStateFlow(0)
  val blacklistCount: StateFlow<Int> = _blacklistCount.asStateFlow()

  private val queue = ConcurrentLinkedQueue<IndexedEntry>()
  private val tabJobs = arrayOfNulls<Job>(4)
  @Volatile private var totalQueueSize = 0
  @Volatile private var stopRequested = false

  private data class IndexedEntry(
    val index: Int,
    val entry: BulkEntry,
  )

  fun getBridge(tabIndex: Int): WebViewAutomationBridge = bridges[tabIndex.coerceIn(0, 3)]

  private fun formatTime(): String {
    val sdf = SimpleDateFormat("HH:mm:ss", Locale.US)
    return sdf.format(Date())
  }

  private fun isoTimestamp(): String {
    val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    sdf.timeZone = TimeZone.getTimeZone("UTC")
    return sdf.format(Date())
  }

  fun appendLog(tabTag: String, message: String, level: LogLevel = LogLevel.INFO) {
    val entry =
      LogEntry(
        id = "${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(5)}",
        time = formatTime(),
        tabTag = tabTag,
        level = level,
        message = message,
      )
    _logs.update { current -> (current + entry).takeLast(250) }
  }

  private fun updateTabState(tabIndex: Int, transform: (TabState) -> TabState) {
    _tabStates.update { list ->
      list.mapIndexed { idx, state ->
        if (idx == tabIndex) transform(state) else state
      }
    }
  }

  fun toggleZoom(tabIndex: Int) {
    updateTabState(tabIndex) { it.copy(isZoomed = !it.isZoomed) }
  }

  fun closeZoom() {
    _tabStates.update { list -> list.map { it.copy(isZoomed = false) } }
  }

  suspend fun rotateFingerprintAndWipe(tabIndex: Int, country: CountryCode, reason: String) {
    val bridge = bridges[tabIndex]
    val prevFp = bridge.currentFingerprint
    val freshFp = fingerprintGenerator.generateFreshFingerprint(country = country, blacklistPrevious = prevFp)
    bridge.wipeSession(freshFp)
    _blacklistCount.value = fingerprintGenerator.blacklistSize()
    updateTabState(tabIndex) {
      it.copy(
        fingerprint = freshFp,
        reloadNonce = it.reloadNonce + 1L,
      )
    }
    appendLog(
      "T${tabIndex + 1}",
      "Rotated MAC ${freshFp.macAddress} | UA ${freshFp.deviceModel} ($reason)",
      LogLevel.INFO,
    )
  }

  fun wipeTab(tabIndex: Int, country: CountryCode) {
    tabJobs[tabIndex]?.cancel()
    tabJobs[tabIndex] = null
    scope.launch {
      rotateFingerprintAndWipe(tabIndex, country, "Manual Wipe")
      updateTabState(tabIndex) {
        it.copy(
          status = TabStatus.PENDING,
          currentEmail = "",
          currentStep = "Wiped & Ready",
          detectedScreen = "UNKNOWN",
          lastError = "",
        )
      }
      refreshRunningFlag()
    }
  }

  fun startAll(password: String, country: CountryCode, bulkEmailsRaw: String, deviceName: String, epin: String) {
    if (password.isBlank()) {
      appendLog("SYS", "Account Password is required before starting.", LogLevel.ERROR)
      return
    }
    val entries = BulkInputParser.parseBulkEntries(bulkEmailsRaw)
    if (entries.isEmpty()) {
      appendLog("SYS", "Bulk email list is empty. Paste pre-created emails first.", LogLevel.ERROR)
      return
    }

    stopAllInternal(silent = true)
    stopRequested = false
    queue.clear()
    entries.forEachIndexed { idx, entry -> queue.add(IndexedEntry(idx, entry)) }
    totalQueueSize = entries.size
    _isRunning.value = true

    appendLog("SYS", "Queue started with ${entries.size} email(s) across 4 tabs (T1-T4). Country: ${country.code}", LogLevel.INFO)

    for (tabIndex in 0..3) {
      launchTabWorker(tabIndex, password, country, deviceName, epin)
    }
  }

  fun runSingleTab(tabIndex: Int, password: String, country: CountryCode, bulkEmailsRaw: String, deviceName: String, epin: String) {
    if (password.isBlank()) {
      appendLog("T${tabIndex + 1}", "Enter Account Password first.", LogLevel.ERROR)
      return
    }
    if (queue.isEmpty()) {
      val entries = BulkInputParser.parseBulkEntries(bulkEmailsRaw)
      if (entries.isEmpty()) {
        appendLog("T${tabIndex + 1}", "No valid pre-created emails loaded.", LogLevel.ERROR)
        return
      }
      entries.forEachIndexed { idx, entry -> queue.add(IndexedEntry(idx, entry)) }
      totalQueueSize = entries.size
    }
    stopRequested = false
    _isRunning.value = true
    tabJobs[tabIndex]?.cancel()
    launchTabWorker(tabIndex, password, country, deviceName, epin)
  }

  fun stopAll() {
    stopAllInternal(silent = false)
  }

  private fun stopAllInternal(silent: Boolean) {
    stopRequested = true
    for (i in 0..3) {
      tabJobs[i]?.cancel()
      tabJobs[i] = null
      updateTabState(i) {
        if (it.status == TabStatus.RUNNING) {
          it.copy(status = TabStatus.PENDING, currentStep = "Stopped")
        } else {
          it
        }
      }
    }
    queue.clear()
    _isRunning.value = false
    if (!silent) {
      appendLog("SYS", "Automation stopped by user.", LogLevel.WARN)
    }
  }

  private fun refreshRunningFlag() {
    val anyActive = tabJobs.any { it != null && it.isActive }
    _isRunning.value = anyActive
  }

  private fun launchTabWorker(
    tabIndex: Int,
    password: String,
    country: CountryCode,
    deviceName: String,
    epin: String,
  ) {
    val tag = "T${tabIndex + 1}"
    tabJobs[tabIndex] =
      scope.launch {
        try {
          while (isActive && !stopRequested) {
            val next = queue.poll() ?: break
            val entry = next.entry
            val total = totalQueueSize.coerceAtLeast(next.index + 1)

            // 1. Rotate fresh MAC + Device Fingerprint BEFORE processing account
            rotateFingerprintAndWipe(tabIndex, country, "Pre-Account Fresh Identity")

            updateTabState(tabIndex) {
              it.copy(
                status = TabStatus.RUNNING,
                currentEmail = entry.email,
                currentStep = "(${next.index + 1}/$total) Starting",
                lastError = "",
              )
            }

            try {
              val record =
                runSingleAccount(
                  tabIndex = tabIndex,
                  entry = entry,
                  index = next.index,
                  total = total,
                  password = password,
                  country = country,
                  deviceName = deviceName,
                  epin = epin,
                )
              repository.addVaultRecord(record)
              updateTabState(tabIndex) {
                it.copy(
                  status = TabStatus.SUCCESS,
                  currentStep = "Completed",
                  lastError = "",
                )
              }
            } catch (skipEx: SkipAndRotateException) {
              appendLog(
                tag,
                "[SKIP] ${entry.email}: ${skipEx.message} -> rotating MAC/Fingerprint & trying next mail",
                LogLevel.WARN,
              )
              val phoneInfo = BulkInputParser.formatPhoneForCountry(country, entry.customPhone)
              repository.addVaultRecord(
                VaultRecord(
                  email = entry.email,
                  password = password,
                  country = "${phoneInfo.countryName} (${phoneInfo.dialCode})",
                  dialCode = phoneInfo.dialCode,
                  phone = phoneInfo.fullNumber,
                  twoFactorStatus = "Skipped",
                  twoFactorSecret = "",
                  deviceName = deviceName.ifBlank { "OJANTHA" },
                  emailDeletedStatus = "No",
                  status = "Skipped",
                  error = skipEx.message ?: "Skipped on error",
                  timestamp = isoTimestamp(),
                  macUsed = bridges[tabIndex].currentFingerprint.macAddress,
                ),
              )
              updateTabState(tabIndex) {
                it.copy(
                  status = TabStatus.SKIPPED,
                  currentStep = "Skipped -> Rotating",
                  lastError = skipEx.message.orEmpty(),
                )
              }
            } catch (e: CancellationException) {
              throw e
            } catch (e: Exception) {
              appendLog(tag, "[ERROR] ${entry.email} failed: ${e.message}. Moving to next email...", LogLevel.ERROR)
              val phoneInfo = BulkInputParser.formatPhoneForCountry(country, entry.customPhone)
              repository.addVaultRecord(
                VaultRecord(
                  email = entry.email,
                  password = password,
                  country = "${phoneInfo.countryName} (${phoneInfo.dialCode})",
                  dialCode = phoneInfo.dialCode,
                  phone = phoneInfo.fullNumber,
                  twoFactorStatus = "Failed",
                  twoFactorSecret = "",
                  deviceName = deviceName.ifBlank { "OJANTHA" },
                  emailDeletedStatus = "No",
                  status = "Failed",
                  error = e.message ?: "Unknown error",
                  timestamp = isoTimestamp(),
                  macUsed = bridges[tabIndex].currentFingerprint.macAddress,
                ),
              )
              updateTabState(tabIndex) {
                it.copy(
                  status = TabStatus.FAILED,
                  currentStep = "Failed",
                  lastError = e.message.orEmpty(),
                )
              }
            } finally {
              // 2. Always rotate fresh MAC + Device Fingerprint AFTER account so used identity is blacklisted
              if (!stopRequested) {
                rotateFingerprintAndWipe(tabIndex, country, "Post-Account Cleanup")
              }
            }
          }
        } finally {
          tabJobs[tabIndex] = null
          refreshRunningFlag()
          if (!stopRequested && queue.isEmpty() && tabJobs.all { it == null || !it.isActive }) {
            appendLog("SYS", "All bulk emails processed.", LogLevel.SUCCESS)
          }
        }
      }
  }

  private class SkipAndRotateException(message: String) : Exception(message)

  private suspend fun sendTabStep(
    tabIndex: Int,
    action: String,
    payload: JSONObject = JSONObject(),
    timeoutMs: Long = 45_000L,
    pollMs: Long = 300L,
    recoveryUrl: String = "",
  ): StepResponse {
    val bridge = bridges[tabIndex]
    val tag = "T${tabIndex + 1}"
    val deadline = System.currentTimeMillis() + timeoutMs
    var lastError: String? = null

    while (System.currentTimeMillis() < deadline) {
      if (stopRequested) throw CancellationException("STOP_REQUESTED")

      if (recoveryUrl.isNotEmpty()) {
        val currentUrl = bridge.getCurrentUrl()
        if (isMetaQuestUrl(currentUrl)) {
          appendLog(tag, "Blocked Meta Quest URL ($currentUrl) -> redirecting back to $recoveryUrl", LogLevel.WARN)
          bridge.navigateAndWait(recoveryUrl)
          delay(400L)
          continue
        }
      }

      val resp = bridge.invokeStep(action, payload)
      if (resp.screen.isNotBlank() && resp.screen != "UNKNOWN") {
        updateTabState(tabIndex) { it.copy(detectedScreen = resp.screen) }
      }

      if (resp.ok) {
        return resp
      }

      if (resp.redirectTo.isNotEmpty()) {
        val target = recoveryUrl.ifEmpty { resp.redirectTo }
        appendLog(tag, "Detected Meta Quest page -> redirecting to $target", LogLevel.WARN)
        bridge.navigateAndWait(target)
        delay(400L)
        continue
      }

      if (resp.skipAndRotate) {
        throw SkipAndRotateException(resp.error.ifBlank { resp.reason.ifBlank { "Rate-limit / missing Try another way" } })
      }

      if (resp.fatal) {
        throw SkipAndRotateException(resp.error.ifBlank { "Fatal error on $action" })
      }

      lastError = resp.error.ifBlank { "Retrying $action" }
      // Human-like jitter on poll
      val jitter = Random.nextLong(0L, 90L)
      delay(pollMs + jitter)
    }

    if (action == "STEP_TRY_ANOTHER_WAY") {
      throw SkipAndRotateException(lastError ?: "Try another way timed out / unavailable")
    }
    throw IllegalStateException(lastError ?: "Step \"$action\" timed out after ${timeoutMs / 1000}s")
  }

  private suspend fun runSingleAccount(
    tabIndex: Int,
    entry: BulkEntry,
    index: Int,
    total: Int,
    password: String,
    country: CountryCode,
    deviceName: String,
    epin: String,
  ): VaultRecord {
    val bridge = bridges[tabIndex]
    val tag = "T${tabIndex + 1}"
    val email = entry.email
    val phoneInfo = BulkInputParser.formatPhoneForCountry(country, entry.customPhone)
    val effectiveDeviceName = deviceName.ifBlank { "OJANTHA" }

    appendLog(tag, "--- [${index + 1}/$total] Starting $email (${phoneInfo.country} ${phoneInfo.dialCode}) MAC=${bridge.currentFingerprint.macAddress} ---", LogLevel.INFO)

    val seenMailIds =
      try {
        tempMailClient.snapshotSeenMailIds(email, epin)
      } catch (_: Exception) {
        emptySet()
      }

    fun setStep(stepLabel: String) {
      updateTabState(tabIndex) { it.copy(currentStep = "(${index + 1}/$total) $stepLabel") }
    }

    // 1. Navigate to fresh Meta AI / Muse login
    setStep("Opening login")
    bridge.navigateAndWait(ENTRY_URLS[0])
    delay(Random.nextLong(900L, 1400L))

    // 2. Enter email -> Continue
    setStep("Submitting email")
    appendLog(tag, "Entering email: $email", LogLevel.INFO)
    sendTabStep(tabIndex, "STEP_SUBMIT_EMAIL", JSONObject().put("email", email), 35_000L)

    // 3. "Enter your code to sign up" -> "Try another way" -> "Get code via email" -> "Continue"
    //    If red error ("Too many attempts. Try again later.") OR missing "Try another way", skips & rotates immediately!
    setStep("Try another way")
    appendLog(tag, "Clicking \"Try another way\" & choosing \"Get code via email\"...", LogLevel.INFO)
    sendTabStep(tabIndex, "STEP_TRY_ANOTHER_WAY", JSONObject().put("email", email), 25_000L)

    // 4. Poll tempmail.plus API for 8-digit OTP & submit on "Confirm your account"
    setStep("Polling 8-digit OTP")
    val otpResult =
      tempMailClient.pollFor8DigitOtp(
        email = email,
        seenIds = seenMailIds,
        epin = epin,
        timeoutMs = 65_000L,
        shouldStop = { stopRequested },
        onLog = { msg -> appendLog(tag, msg, LogLevel.INFO) },
      )
    appendLog(tag, "Received 8-digit OTP: ${otpResult.otp} (${otpResult.subject.ifBlank { "Meta" }})", LogLevel.SUCCESS)

    setStep("Confirming OTP")
    sendTabStep(tabIndex, "STEP_SUBMIT_OTP", JSONObject().put("otp", otpResult.otp), 30_000L)

    // 5. "Create a new password" -> Reset password -> Wait for "Join the waitlist"
    setStep("Setting password")
    appendLog(tag, "Setting new account password...", LogLevel.INFO)
    sendTabStep(tabIndex, "STEP_SET_PASSWORD", JSONObject().put("password", password), 35_000L, 250L)

    setStep("Detecting waitlist")
    sendTabStep(tabIndex, "STEP_WAIT_WAITLIST", JSONObject(), 25_000L, 200L)
    appendLog(tag, "Waitlist detected -> opening 2FA URL...", LogLevel.INFO)
    delay(300L)

    val phonePayload =
      JSONObject().apply {
        put("countryCode", phoneInfo.country)
        put("countryName", phoneInfo.countryName)
        put("dialCode", phoneInfo.dialCode)
        put("searchTerms", JSONArray(country.searchTerms))
        put("localNumber", phoneInfo.localNumber)
      }

    // 6. Open 2FA URL -> SMS or WhatsApp -> enter phone number -> Next
    setStep("2FA SMS phone prime")
    bridge.navigateAndWait(URL_TWO_FACTOR)
    appendLog(tag, "Priming ${phoneInfo.country} phone (${phoneInfo.localNumber}) via SMS or WhatsApp...", LogLevel.INFO)
    sendTabStep(tabIndex, "STEP_2FA_PRIME_SMS_PHONE", phonePayload, 45_000L, 250L, URL_TWO_FACTOR)

    // 7. Open Contact points URL -> Add mobile number
    delay(350L)
    setStep("Adding ${phoneInfo.country} phone")
    appendLog(tag, "Opening Contact info to add phone...", LogLevel.INFO)
    bridge.navigateAndWait(URL_CONTACT_POINTS)
    sendTabStep(tabIndex, "STEP_ADD_PHONE_NUMBER", phonePayload, 45_000L, 250L, URL_LOGIN_SECURITY)

    // 8. Open 2FA URL -> Authentication app -> Copy 2FA key -> OJANTHA -> 6-digit TOTP -> Done
    delay(350L)
    setStep("Setting up 2FA")
    appendLog(tag, "Opening 2FA URL & copying Base32 secret key...", LogLevel.INFO)
    bridge.navigateAndWait(URL_TWO_FACTOR)

    val keyResp = sendTabStep(tabIndex, "STEP_2FA_GET_SECRET", JSONObject(), 45_000L, 250L, URL_TWO_FACTOR)
    val base32Secret = keyResp.secret
    appendLog(tag, "Copied 2FA Base32 key: $base32Secret", LogLevel.SUCCESS)

    val totpCode = TotpGenerator.generateTotpCode(base32Secret, waitFreshWindow = true) { msg ->
      appendLog(tag, msg, LogLevel.INFO)
    }
    appendLog(tag, "Generated 6-digit TOTP: $totpCode (Device: $effectiveDeviceName)", LogLevel.INFO)

    sendTabStep(
      tabIndex,
      "STEP_2FA_COMPLETE",
      JSONObject().apply {
        put("deviceName", effectiveDeviceName)
        put("totpCode", totpCode)
      },
      45_000L,
      250L,
      URL_TWO_FACTOR,
    )
    appendLog(tag, "Two-factor authentication set up & Done clicked!", LogLevel.SUCCESS)

    // 9. Open Contact points URL -> Delete email & auto-fill password when prompted
    delay(350L)
    setStep("Deleting email")
    appendLog(tag, "Opening Contact info to delete $email...", LogLevel.INFO)
    bridge.navigateAndWait(URL_CONTACT_POINTS)
    sendTabStep(
      tabIndex,
      "STEP_DELETE_EMAIL",
      JSONObject().apply {
        put("email", email)
        put("password", password)
      },
      45_000L,
      250L,
      URL_LOGIN_SECURITY,
    )

    appendLog(tag, "Completed $email | Phone: ${phoneInfo.fullNumber} | 2FA: ON | Email Deleted", LogLevel.SUCCESS)

    return VaultRecord(
      email = email,
      password = password,
      country = "${phoneInfo.countryName} (${phoneInfo.dialCode})",
      dialCode = phoneInfo.dialCode,
      phone = phoneInfo.fullNumber,
      twoFactorStatus = "ON (Authenticator App)",
      twoFactorSecret = base32Secret,
      deviceName = effectiveDeviceName,
      emailDeletedStatus = "Deleted",
      status = "Completed",
      error = "",
      timestamp = isoTimestamp(),
      macUsed = bridge.currentFingerprint.macAddress,
    )
  }

  fun release() {
    stopAllInternal(silent = true)
    bridges.forEach { it.destroy() }
  }
}
