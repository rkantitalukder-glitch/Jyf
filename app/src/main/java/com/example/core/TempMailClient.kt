package com.example.core

import java.io.IOException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject

data class TempMailItem(
  val mailId: String,
  val fromMail: String,
  val fromName: String,
  val from: String,
  val subject: String,
  val text: String,
  val html: String,
)

data class TempMailDetail(
  val subject: String,
  val text: String,
  val html: String,
)

data class OtpPollResult(
  val otp: String,
  val mailId: String,
  val subject: String,
)

class TempMailClient(
  private val httpClient: OkHttpClient =
    OkHttpClient.Builder()
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(20, TimeUnit.SECONDS)
      .build(),
) {
  companion object {
    private val CONTEXTUAL_PATTERNS =
      listOf(
        Regex("confirmation\\s*code[^0-9]{0,30}(\\b\\d{8}\\b)", RegexOption.IGNORE_CASE),
        Regex("password\\s*reset[^0-9]{0,60}(\\b\\d{8}\\b)", RegexOption.IGNORE_CASE),
        Regex("enter\\s*(?:the\\s*)?(?:following\\s*)?(?:confirmation\\s*)?code[^0-9]{0,30}(\\b\\d{8}\\b)", RegexOption.IGNORE_CASE),
        Regex("code[^0-9]{0,20}(\\b\\d{8}\\b)", RegexOption.IGNORE_CASE),
      )

    private val GENERAL_8_DIGIT = Regex("\\b\\d{8}\\b")
    private val DATE_LIKE_8_DIGIT = Regex("^(19|20)\\d{6}$")

    fun encode(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8.name())

    fun listPrimaryUrl(email: String, epin: String = ""): String =
      "https://tempmail.plus/api/mails/?email=${encode(email)}&limit=20&epin=${encode(epin)}"

    fun detailPrimaryUrl(mailId: String, email: String, epin: String = ""): String =
      "https://tempmail.plus/api/mails/${encode(mailId)}?email=${encode(email)}&epin=${encode(epin)}"

    fun listFallbackUrl(email: String): String =
      "https://tempmail.plus/en/?action=getMessages&email=${encode(email)}"

    fun detailFallbackAUrl(mailId: String, email: String): String =
      "https://tempmail.plus/en/?action=getMessage&id=${encode(mailId)}&email=${encode(email)}"

    fun detailFallbackBUrl(mailId: String, email: String): String =
      "https://tempmail.plus/en/?action=readMessage&id=${encode(mailId)}&email=${encode(email)}"

    fun stripHtmlToText(html: String?): String {
      if (html.isNullOrBlank()) return ""
      var out = html
      out = out.replace(Regex("<style[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), " ")
      out = out.replace(Regex("<script[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), " ")
      out = out.replace(Regex("<[^>]+>"), " ")
      out = out.replace("&nbsp;", " ", ignoreCase = true)
      out = out.replace("&amp;", "&", ignoreCase = true)
      out = out.replace("&lt;", "<", ignoreCase = true)
      out = out.replace("&gt;", ">", ignoreCase = true)
      out =
        out.replace(Regex("&#(\\d+);")) { mr ->
          val code = mr.groupValues[1].toIntOrNull()
          if (code != null && code in 0..65535) code.toChar().toString() else " "
        }
      return out.replace(Regex("\\s+"), " ").trim()
    }

    /**
     * Extracts exact 8-digit confirmation OTP (\b\d{8}\b) from email subject/body.
     */
    fun extractEightDigitOtp(
      subject: String = "",
      textBody: String = "",
      htmlBody: String = "",
    ): String? {
      val combinedText = listOf(subject, textBody, stripHtmlToText(htmlBody)).joinToString("\n")

      for (regex in CONTEXTUAL_PATTERNS) {
        val match = regex.find(combinedText)
        val otp = match?.groupValues?.getOrNull(1)
        if (!otp.isNullOrBlank()) return otp
      }

      for (match in GENERAL_8_DIGIT.findAll(combinedText)) {
        val candidate = match.value
        if (DATE_LIKE_8_DIGIT.matches(candidate)) continue
        return candidate
      }

      return null
    }

    fun isRelevantMetaEmail(item: TempMailItem): Boolean {
      val from = "${item.fromMail} ${item.fromName} ${item.from}".lowercase()
      val subject = item.subject.lowercase()
      return from.contains("meta") ||
        subject.contains("password reset") ||
        subject.contains("confirmation") ||
        subject.contains("security") ||
        subject.contains("code")
    }
  }

  private suspend fun fetchRaw(url: String): String = withContext(Dispatchers.IO) {
    val request =
      Request.Builder()
        .url(url)
        .header("Accept", "application/json, text/plain, */*")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Cache-Control", "no-store")
        .get()
        .build()

    httpClient.newCall(request).execute().use { response ->
      if (!response.isSuccessful) {
        throw IOException("HTTP ${response.code} from $url")
      }
      response.body?.string().orEmpty()
    }
  }

  private fun parseMailListPayload(rawText: String): List<TempMailItem> {
    val trimmed = rawText.trim()
    if (trimmed.isEmpty()) return emptyList()
    val items = mutableListOf<TempMailItem>()

    val arr: JSONArray? =
      when {
        trimmed.startsWith("[") -> JSONArray(trimmed)
        trimmed.startsWith("{") -> JSONObject(trimmed).optJSONArray("mail_list")
        else -> null
      }

    if (arr != null) {
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val mailId = obj.opt("mail_id")?.toString() ?: obj.opt("id")?.toString() ?: ""
        items.add(
          TempMailItem(
            mailId = mailId,
            fromMail = obj.optString("from_mail", ""),
            fromName = obj.optString("from_name", ""),
            from = obj.optString("from", ""),
            subject = obj.optString("subject", ""),
            text = obj.optString("text", obj.optString("body", "")),
            html = obj.optString("html", ""),
          ),
        )
      }
    }
    return items
  }

  suspend fun listInbox(
    email: String,
    epin: String = "",
    onWarn: ((String) -> Unit)? = null,
  ): List<TempMailItem> {
    try {
      val raw = fetchRaw(listPrimaryUrl(email, epin))
      val parsed = parseMailListPayload(raw)
      if (parsed.isNotEmpty() || raw.contains("mail_list")) {
        return parsed
      }
    } catch (e: Exception) {
      onWarn?.invoke("Primary inbox endpoint error: ${e.message}")
    }

    try {
      val fbRaw = fetchRaw(listFallbackUrl(email))
      return parseMailListPayload(fbRaw)
    } catch (_: Exception) {
      // Ignore fallback failure
    }

    return emptyList()
  }

  suspend fun readMessage(mailId: String, email: String, epin: String = ""): TempMailDetail? {
    val endpoints =
      listOf(
        detailPrimaryUrl(mailId, email, epin),
        detailFallbackAUrl(mailId, email),
        detailFallbackBUrl(mailId, email),
      )

    for (url in endpoints) {
      try {
        val raw = fetchRaw(url)
        val trimmed = raw.trim()
        if (trimmed.startsWith("{")) {
          val obj = JSONObject(trimmed)
          val text = obj.optString("text", obj.optString("body", ""))
          val html = obj.optString("html", "")
          val subject = obj.optString("subject", "")
          if (text.isNotEmpty() || html.isNotEmpty() || subject.isNotEmpty()) {
            return TempMailDetail(subject = subject, text = text, html = html)
          }
        } else if (trimmed.isNotEmpty()) {
          return TempMailDetail(subject = "", text = "", html = trimmed)
        }
      } catch (_: Exception) {
        // Try next endpoint
      }
    }
    return null
  }

  suspend fun snapshotSeenMailIds(email: String, epin: String = ""): Set<String> {
    return listInbox(email, epin).mapNotNull { it.mailId.takeIf(String::isNotBlank) }.toSet()
  }

  suspend fun pollFor8DigitOtp(
    email: String,
    seenIds: Set<String>,
    epin: String = "",
    timeoutMs: Long = 65_000L,
    shouldStop: () -> Boolean,
    onLog: (String) -> Unit,
  ): OtpPollResult {
    val deadline = System.currentTimeMillis() + timeoutMs
    var attempt = 0

    while (System.currentTimeMillis() < deadline) {
      if (shouldStop()) throw InterruptedException("STOP_REQUESTED")
      attempt += 1

      val mails = listInbox(email, epin)
      val unseen = mails.filter { !seenIds.contains(it.mailId) }
      val seen = mails.filter { seenIds.contains(it.mailId) }
      val ordered = (unseen + seen).sortedByDescending { if (isRelevantMetaEmail(it)) 1 else 0 }

      for (item in ordered) {
        if (item.mailId.isBlank()) continue
        val isNew = !seenIds.contains(item.mailId)
        if (!isNew && !isRelevantMetaEmail(item)) continue

        val detail = readMessage(item.mailId, email, epin)
        val subject = detail?.subject?.ifBlank { item.subject } ?: item.subject
        val textBody = detail?.text?.ifBlank { item.text } ?: item.text
        val htmlBody = detail?.html?.ifBlank { item.html } ?: item.html

        val otp = extractEightDigitOtp(subject, textBody, htmlBody)
        if (otp != null) {
          if (!isNew && unseen.isEmpty() && attempt < 4) {
            continue
          }
          return OtpPollResult(otp = otp, mailId = item.mailId, subject = subject)
        }
      }

      onLog("Waiting for 8-digit OTP at $email (poll #$attempt)...")
      delay(2500L)
    }

    throw IllegalStateException("Timed out after ${timeoutMs / 1000}s waiting for 8-digit OTP at $email")
  }
}
