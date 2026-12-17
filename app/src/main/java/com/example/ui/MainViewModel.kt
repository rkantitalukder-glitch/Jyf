package com.example.ui

import android.app.Application
import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.core.BulkInputParser
import com.example.core.XlsxExporter
import com.example.data.PersistedSettings
import com.example.data.VaultRepository
import com.example.fingerprint.FingerprintGenerator
import com.example.model.CountryCode
import com.example.model.LogEntry
import com.example.model.LogLevel
import com.example.model.TabState
import com.example.model.VaultRecord
import com.example.webview.AutomationOrchestrator
import com.example.webview.WebViewAutomationBridge
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainViewModel(application: Application) : AndroidViewModel(application) {
  private val repository = VaultRepository(application)
  val fingerprintGenerator = FingerprintGenerator(repository)
  val orchestrator = AutomationOrchestrator(application, repository, fingerprintGenerator)

  val settings: StateFlow<PersistedSettings> =
    repository.settingsFlow.stateIn(
      scope = viewModelScope,
      started = SharingStarted.Eagerly,
      initialValue = PersistedSettings(),
    )

  val vaultRecords: StateFlow<List<VaultRecord>> =
    repository.vaultRecordsFlow.stateIn(
      scope = viewModelScope,
      started = SharingStarted.Eagerly,
      initialValue = emptyList(),
    )

  val completedCount: StateFlow<Int> =
    vaultRecords
      .map { list -> list.count { it.status == "Completed" } }
      .stateIn(viewModelScope, SharingStarted.Eagerly, 0)

  val tabStates: StateFlow<List<TabState>> = orchestrator.tabStates
  val isRunning: StateFlow<Boolean> = orchestrator.isRunning
  val logs: StateFlow<List<LogEntry>> = orchestrator.logs
  val blacklistCount: StateFlow<Int> = orchestrator.blacklistCount

  private val _toastMessage = MutableStateFlow<String?>(null)
  val toastMessage: StateFlow<String?> = _toastMessage.asStateFlow()

  private val _showDeleteConfirm = MutableStateFlow(false)
  val showDeleteConfirm: StateFlow<Boolean> = _showDeleteConfirm.asStateFlow()

  init {
    viewModelScope.launch(Dispatchers.IO) {
      fingerprintGenerator.ensureLoaded()
    }
  }

  fun getBridge(tabIndex: Int): WebViewAutomationBridge = orchestrator.getBridge(tabIndex)

  fun updatePassword(password: String) {
    viewModelScope.launch { repository.savePassword(password) }
  }

  fun updateCountry(country: CountryCode) {
    viewModelScope.launch { repository.saveCountry(country) }
  }

  fun updateBulkEmails(raw: String) {
    viewModelScope.launch { repository.saveBulkEmailsRaw(raw) }
  }

  fun countLoadedEmails(raw: String): Int = BulkInputParser.parseBulkEntries(raw).size

  fun startAll() {
    val s = settings.value
    if (s.accountPassword.length < 6) {
      _toastMessage.value = "Account password must be at least 6 characters."
      return
    }
    if (countLoadedEmails(s.bulkEmailsRaw) == 0) {
      _toastMessage.value = "Paste at least one valid pre-created email first."
      return
    }
    orchestrator.startAll(
      password = s.accountPassword,
      country = s.country,
      bulkEmailsRaw = s.bulkEmailsRaw,
      deviceName = s.deviceName,
      epin = s.epin,
    )
  }

  fun stopAll() {
    orchestrator.stopAll()
  }

  fun runTab(tabIndex: Int) {
    val s = settings.value
    if (s.accountPassword.length < 6) {
      _toastMessage.value = "Account password must be at least 6 characters."
      return
    }
    orchestrator.runSingleTab(
      tabIndex = tabIndex,
      password = s.accountPassword,
      country = s.country,
      bulkEmailsRaw = s.bulkEmailsRaw,
      deviceName = s.deviceName,
      epin = s.epin,
    )
  }

  fun wipeTab(tabIndex: Int) {
    orchestrator.wipeTab(tabIndex, settings.value.country)
  }

  fun toggleZoom(tabIndex: Int) {
    orchestrator.toggleZoom(tabIndex)
  }

  fun closeZoom() {
    orchestrator.closeZoom()
  }

  fun requestDeleteVault() {
    _showDeleteConfirm.value = true
  }

  fun dismissDeleteVault() {
    _showDeleteConfirm.value = false
  }

  fun confirmDeleteVault() {
    viewModelScope.launch {
      repository.clearVault()
      _showDeleteConfirm.value = false
      _toastMessage.value = "Vault records cleared."
      orchestrator.appendLog("SYS", "Vault records deleted by user.", LogLevel.WARN)
    }
  }

  fun downloadXlsx() {
    viewModelScope.launch {
      val records = repository.getAllVaultRecords()
      if (records.isEmpty()) {
        _toastMessage.value = "No saved vault records to export."
        return@launch
      }

      val result =
        withContext(Dispatchers.IO) {
          runCatching {
            val bytes = XlsxExporter.buildWorkbookBytes(records)
            val stamp = SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US).format(Date())
            val fileName = "meta-ai-accounts-$stamp.xlsx"
            val app = getApplication<Application>()

            // Save to Downloads via MediaStore on API 29+ (zero broad storage permissions)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
              val values =
                ContentValues().apply {
                  put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                  put(
                    MediaStore.Downloads.MIME_TYPE,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                  )
                  put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                }
              val uri = app.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
              if (uri != null) {
                app.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                return@runCatching Pair(fileName, uri)
              }
            }

            // Fallback: app cache + FileProvider share sheet
            val outFile = File(app.cacheDir, fileName)
            outFile.writeBytes(bytes)
            val uri = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", outFile)
            Pair(fileName, uri)
          }
        }

      result.onSuccess { (fileName, uri) ->
        _toastMessage.value = "Saved $fileName (${records.size} records)"
        orchestrator.appendLog("SYS", "Exported XLSX: $fileName (${records.size} rows)", LogLevel.SUCCESS)

        // Offer quick open/share chooser safely
        try {
          val app = getApplication<Application>()
          val shareIntent =
            Intent(Intent.ACTION_SEND).apply {
              type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              putExtra(Intent.EXTRA_STREAM, uri)
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
          val chooser =
            Intent.createChooser(shareIntent, "Export $fileName").apply {
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
          app.startActivity(chooser)
        } catch (_: Throwable) {
          // Download already persisted to MediaStore Downloads
        }
      }.onFailure { err ->
        _toastMessage.value = "XLSX export failed: ${err.message}"
        orchestrator.appendLog("SYS", "XLSX export failed: ${err.message}", LogLevel.ERROR)
      }
    }
  }

  fun clearToast() {
    _toastMessage.value = null
  }

  override fun onCleared() {
    super.onCleared()
    orchestrator.release()
  }
}
