package com.example.webview

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.example.model.DeviceFingerprint
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

data class StepResponse(
  val ok: Boolean,
  val screen: String = "UNKNOWN",
  val secret: String = "",
  val redirectTo: String = "",
  val fatal: Boolean = false,
  val skipAndRotate: Boolean = false,
  val reason: String = "",
  val error: String = "",
)

class WebViewAutomationBridge(
  private val context: Context,
  val tabIndex: Int,
  private val sessionIsolator: TabSessionIsolator,
  initialFingerprint: DeviceFingerprint,
) {
  @Volatile var webView: WebView? = null
    private set

  @Volatile var currentFingerprint: DeviceFingerprint = initialFingerprint
    private set

  private val pendingCalls = ConcurrentHashMap<String, CompletableDeferred<StepResponse>>()
  @Volatile private var pageLoadDeferred: CompletableDeferred<Unit>? = null

  private val spoofJs: String by lazy {
    context.assets.open("fingerprint_spoof.js").bufferedReader().use { it.readText() }
  }

  private val contentEngineJs: String by lazy {
    context.assets.open("meta_content_engine.js").bufferedReader().use { it.readText() }
  }

  private inner class AndroidJsInterface {
    @JavascriptInterface
    fun onResult(callId: String, jsonStr: String) {
      val deferred = pendingCalls.remove(callId) ?: return
      val parsed = parseStepResponse(jsonStr)
      deferred.complete(parsed)
    }
  }

  private fun parseStepResponse(jsonStr: String): StepResponse {
    return try {
      val obj = JSONObject(jsonStr)
      StepResponse(
        ok = obj.optBoolean("ok", false),
        screen = obj.optString("screen", "UNKNOWN"),
        secret = obj.optString("secret", ""),
        redirectTo = obj.optString("redirectTo", ""),
        fatal = obj.optBoolean("fatal", false),
        skipAndRotate = obj.optBoolean("skipAndRotate", false),
        reason = obj.optString("reason", ""),
        error = obj.optString("error", ""),
      )
    } catch (e: Exception) {
      StepResponse(ok = false, error = "Bridge parse error: ${e.message}")
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  fun getOrCreateWebView(): WebView {
    webView?.let { return it }

    val wv =
      WebView(context).apply {
        setBackgroundColor(android.graphics.Color.parseColor("#090B10"))
        sessionIsolator.attachTabProfile(tabIndex, this)

        settings.apply {
          javaScriptEnabled = true
          domStorageEnabled = true
          databaseEnabled = true
          useWideViewPort = true
          loadWithOverviewMode = true
          setSupportZoom(false)
          builtInZoomControls = false
          displayZoomControls = false
          mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
          javaScriptCanOpenWindowsAutomatically = true
          mediaPlaybackRequiresUserGesture = true
          userAgentString = currentFingerprint.userAgent
        }

        addJavascriptInterface(AndroidJsInterface(), "__AndroidMetaBridge")

        webChromeClient = WebChromeClient()
        webViewClient =
          object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
              return false
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
              super.onPageStarted(view, url, favicon)
              if (url != null && url != "about:blank") {
                view?.let { injectFingerprintScript(it, currentFingerprint) }
              }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
              super.onPageFinished(view, url)
              if (url != null && url != "about:blank") {
                view?.let { injectFingerprintAndEngine(it) }
              }
              pageLoadDeferred?.complete(Unit)
            }

            override fun onRenderProcessGone(
              view: WebView?,
              detail: android.webkit.RenderProcessGoneDetail?,
            ): Boolean {
              webView = null
              pageLoadDeferred?.complete(Unit)
              return true
            }
          }
      }

    webView = wv
    return wv
  }

  fun applyFingerprint(fp: DeviceFingerprint) {
    currentFingerprint = fp
    val wv = webView ?: return
    wv.post {
      try {
        wv.settings.userAgentString = fp.userAgent
        injectFingerprintScript(wv, fp)
      } catch (_: Throwable) {
      }
    }
  }

  private fun injectFingerprintScript(wv: WebView, fp: DeviceFingerprint) {
    val fpJson =
      JSONObject().apply {
        put("id", fp.id)
        put("macAddress", fp.macAddress)
        put("userAgent", fp.userAgent)
        put("deviceModel", fp.deviceModel)
        put("platform", fp.platform)
        put("screenWidth", fp.screenWidth)
        put("screenHeight", fp.screenHeight)
        put("pixelRatio", fp.pixelRatio)
        put("timezone", fp.timezone)
        put("webglVendor", fp.webglVendor)
        put("webglRenderer", fp.webglRenderer)
        put("canvasNoiseSeed", fp.canvasNoiseSeed)
        put("hardwareConcurrency", fp.hardwareConcurrency)
        put("deviceMemoryGb", fp.deviceMemoryGb)
        put("language", fp.language)
      }
    wv.evaluateJavascript("$spoofJs\nwindow.__applyMetaTaskFingerprint($fpJson);", null)
  }

  private fun injectFingerprintAndEngine(wv: WebView) {
    try {
      injectFingerprintScript(wv, currentFingerprint)
      wv.evaluateJavascript(contentEngineJs, null)
    } catch (_: Throwable) {
    }
  }

  suspend fun navigateAndWait(url: String, timeoutMs: Long = 25_000L) {
    val deferred = CompletableDeferred<Unit>()
    pageLoadDeferred = deferred

    withContext(Dispatchers.Main) {
      val wv = getOrCreateWebView()
      wv.settings.userAgentString = currentFingerprint.userAgent
      val headers = mapOf("X-Client-MAC" to currentFingerprint.macAddress)
      wv.loadUrl(url, headers)
    }

    withTimeoutOrNull(timeoutMs) {
      deferred.await()
    }
  }

  suspend fun getCurrentUrl(): String = withContext(Dispatchers.Main) {
    webView?.url.orEmpty()
  }

  suspend fun invokeStep(
    action: String,
    payload: JSONObject = JSONObject(),
    callTimeoutMs: Long = 6_000L,
  ): StepResponse {
    val callId = UUID.randomUUID().toString()
    val deferred = CompletableDeferred<StepResponse>()
    pendingCalls[callId] = deferred

    withContext(Dispatchers.Main) {
      val wv = getOrCreateWebView()
      injectFingerprintAndEngine(wv)
      val script = "window.__MetaAutoInvoke(${JSONObject.quote(callId)}, ${JSONObject.quote(action)}, ${payload});"
      wv.evaluateJavascript(script, null)
    }

    val result =
      withTimeoutOrNull(callTimeoutMs) {
        deferred.await()
      }
    pendingCalls.remove(callId)
    return result ?: StepResponse(ok = false, error = "JS bridge timeout on $action")
  }

  suspend fun wipeSession(newFingerprint: DeviceFingerprint) {
    currentFingerprint = newFingerprint
    sessionIsolator.wipeTabSession(tabIndex, webView)
    withContext(Dispatchers.Main) {
      webView?.settings?.userAgentString = newFingerprint.userAgent
    }
  }

  fun destroy() {
    pendingCalls.clear()
    webView?.let { wv ->
      wv.stopLoading()
      wv.destroy()
    }
    webView = null
  }
}
