package com.example.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.model.CountryCode
import com.example.model.DeviceFingerprint
import com.example.model.VaultRecord
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.settingsDataStore: DataStore<Preferences> by preferencesDataStore(name = "metatask_settings")

data class PersistedSettings(
  val accountPassword: String = "",
  val country: CountryCode = CountryCode.US,
  val bulkEmailsRaw: String = "",
  val epin: String = "",
  val deviceName: String = "OJANTHA",
)

class VaultRepository(private val context: Context) {
  private val db = VaultDatabase.getInstance(context)
  private val vaultDao = db.vaultDao()
  private val blacklistDao = db.blacklistDao()

  private object Keys {
    val ACCOUNT_PASSWORD = stringPreferencesKey("account_password")
    val COUNTRY = stringPreferencesKey("country")
    val BULK_EMAILS_RAW = stringPreferencesKey("bulk_emails_raw")
    val EPIN = stringPreferencesKey("epin")
    val DEVICE_NAME = stringPreferencesKey("device_name")
  }

  val vaultRecordsFlow: Flow<List<VaultRecord>> = vaultDao.observeAll().mapToDomain()

  val settingsFlow: Flow<PersistedSettings> =
    context.settingsDataStore.data.map { prefs ->
      PersistedSettings(
        accountPassword = prefs[Keys.ACCOUNT_PASSWORD] ?: "",
        country = CountryCode.fromCode(prefs[Keys.COUNTRY] ?: "US"),
        bulkEmailsRaw = prefs[Keys.BULK_EMAILS_RAW] ?: "",
        epin = prefs[Keys.EPIN] ?: "",
        deviceName = prefs[Keys.DEVICE_NAME] ?: "OJANTHA",
      )
    }

  suspend fun getSettings(): PersistedSettings = settingsFlow.first()

  suspend fun savePassword(password: String) {
    context.settingsDataStore.edit { it[Keys.ACCOUNT_PASSWORD] = password }
  }

  suspend fun saveCountry(country: CountryCode) {
    context.settingsDataStore.edit { it[Keys.COUNTRY] = country.code }
  }

  suspend fun saveBulkEmailsRaw(raw: String) {
    context.settingsDataStore.edit { it[Keys.BULK_EMAILS_RAW] = raw }
  }

  suspend fun saveEpin(epin: String) {
    context.settingsDataStore.edit { it[Keys.EPIN] = epin }
  }

  suspend fun saveDeviceName(name: String) {
    context.settingsDataStore.edit { it[Keys.DEVICE_NAME] = name.ifBlank { "OJANTHA" } }
  }

  suspend fun addVaultRecord(record: VaultRecord): Long =
    vaultDao.insert(VaultRecordEntity.fromDomain(record))

  suspend fun getAllVaultRecords(): List<VaultRecord> =
    vaultDao.getAll().map { it.toDomain() }

  suspend fun clearVault() {
    vaultDao.deleteAll()
  }

  suspend fun loadBlacklistedMacs(): Set<String> = blacklistDao.getAllMacs().toSet()

  suspend fun loadBlacklistedDeviceIds(): Set<String> = blacklistDao.getAllDeviceIds().toSet()

  suspend fun loadBlacklistedSignatures(): Set<String> = blacklistDao.getAllSignatures().toSet()

  suspend fun blacklistFingerprint(fp: DeviceFingerprint) {
    blacklistDao.insert(
      BlacklistedFingerprintEntity(
        signatureKey = fp.signatureKey(),
        macAddress = fp.macAddress,
        deviceId = fp.id,
        createdAtMs = System.currentTimeMillis(),
      ),
    )
  }

  suspend fun getBlacklistCount(): Int = blacklistDao.count()
}
