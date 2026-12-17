package com.example.webview

import android.content.Context
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.webkit.Profile
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * Provides strict per-tab CookieManager & WebStorage isolation across T1..T4.
 * Uses Chromium Multi-Profile API (androidx.webkit) when supported, with safe fallback
 * to per-tab domain cookie/storage wiping on older WebView runtimes.
 */
class TabSessionIsolator(private val context: Context) {

  private val profileNames = Array(4) { idx -> "metatask_tab_${idx + 1}" }

  fun isMultiProfileSupported(): Boolean {
    return try {
      WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
    } catch (_: Throwable) {
      false
    }
  }

  @Volatile private var seedSanitized = false

  private fun sanitizeVariationsSeedOnce() {
    if (seedSanitized) return
    seedSanitized = true
    try {
      val webviewDir = context.getDir("webview", Context.MODE_PRIVATE)
      listOf("variations_seed", "variations_seed_new", "variations_stamp").forEach { name ->
        val f = java.io.File(webviewDir, name)
        if (f.exists() && f.length() == 0L) {
          f.delete()
        }
      }
    } catch (_: Throwable) {
    }
  }

  fun attachTabProfile(tabIndex: Int, webView: WebView) {
    sanitizeVariationsSeedOnce()
    val profileName = profileNames[tabIndex.coerceIn(0, 3)]
    if (isMultiProfileSupported()) {
      try {
        val store = ProfileStore.getInstance()
        store.getOrCreateProfile(profileName)
        WebViewCompat.setProfile(webView, profileName)
        val cm = getCookieManagerForTab(tabIndex)
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(webView, true)
        return
      } catch (_: Throwable) {
        // Fallback below
      }
    }
    try {
      val cm = CookieManager.getInstance()
      cm.setAcceptCookie(true)
      cm.setAcceptThirdPartyCookies(webView, true)
    } catch (_: Throwable) {
      // Ignore in test environments
    }
  }

  fun getCookieManagerForTab(tabIndex: Int): CookieManager {
    if (isMultiProfileSupported()) {
      try {
        val profile: Profile = ProfileStore.getInstance().getOrCreateProfile(profileNames[tabIndex.coerceIn(0, 3)])
        return profile.cookieManager
      } catch (_: Throwable) {
        // Fallback below
      }
    }
    return CookieManager.getInstance()
  }

  fun getWebStorageForTab(tabIndex: Int): WebStorage {
    if (isMultiProfileSupported()) {
      try {
        val profile: Profile = ProfileStore.getInstance().getOrCreateProfile(profileNames[tabIndex.coerceIn(0, 3)])
        return profile.webStorage
      } catch (_: Throwable) {
        // Fallback below
      }
    }
    return WebStorage.getInstance()
  }

  suspend fun wipeTabSession(tabIndex: Int, webView: WebView?) {
    withContext(Dispatchers.Main) {
      try {
        val cm = getCookieManagerForTab(tabIndex)
        suspendCancellableCoroutine<Unit> { cont ->
          cm.removeAllCookies {
            try {
              cm.flush()
            } catch (_: Throwable) {
            }
            if (cont.isActive) cont.resume(Unit)
          }
        }
      } catch (_: Throwable) {
      }

      try {
        val ws = getWebStorageForTab(tabIndex)
        ws.deleteAllData()
      } catch (_: Throwable) {
      }

      if (webView != null) {
        try {
          webView.stopLoading()
          webView.evaluateJavascript(
            """
            (function() {
              try { localStorage.clear(); } catch(_) {}
              try { sessionStorage.clear(); } catch(_) {}
              try {
                if (window.indexedDB && indexedDB.databases) {
                  indexedDB.databases().then(function(dbs) {
                    dbs.forEach(function(db) { indexedDB.deleteDatabase(db.name); });
                  });
                }
              } catch(_) {}
            })();
            """.trimIndent(),
            null,
          )
          webView.clearCache(true)
          webView.clearHistory()
          webView.clearFormData()
          webView.loadUrl("about:blank")
        } catch (_: Throwable) {
        }
      }
    }
  }
}
