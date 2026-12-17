package com.example.model

enum class CountryCode(
  val code: String,
  val countryName: String,
  val dialCode: String,
  val searchTerms: List<String>,
) {
  US("US", "United States", "+1", listOf("United States (+1)", "United States", "+1")),
  CA("CA", "Canada", "+1", listOf("Canada (+1)", "Canada", "+1")),
  BD("BD", "Bangladesh", "+880", listOf("Bangladesh (+880)", "Bangladesh", "+880")),
  JP("JP", "Japan", "+81", listOf("Japan (+81)", "Japan", "+81"));

  companion object {
    fun fromCode(code: String): CountryCode = entries.firstOrNull { it.code == code } ?: US
  }
}

data class BulkEntry(
  val email: String,
  val customPhone: String = "",
)

data class FormattedPhone(
  val country: String,
  val countryName: String,
  val dialCode: String,
  val localNumber: String,
  val fullNumber: String,
)

data class DeviceFingerprint(
  val id: String,
  val macAddress: String,
  val userAgent: String,
  val deviceModel: String,
  val platform: String,
  val screenWidth: Int,
  val screenHeight: Int,
  val pixelRatio: Double,
  val timezone: String,
  val webglVendor: String,
  val webglRenderer: String,
  val canvasNoiseSeed: Long,
  val hardwareConcurrency: Int,
  val deviceMemoryGb: Int,
  val language: String = "en-US",
) {
  fun signatureKey(): String = "$macAddress|$id|$userAgent|${screenWidth}x${screenHeight}|$canvasNoiseSeed"
}

enum class TabStatus(val label: String) {
  PENDING("Pending"),
  RUNNING("Running"),
  SUCCESS("Success"),
  FAILED("Failed"),
  SKIPPED("Skipped"),
}

data class TabState(
  val tabIndex: Int,
  val tabLabel: String = "T${tabIndex + 1}",
  val status: TabStatus = TabStatus.PENDING,
  val currentEmail: String = "",
  val currentStep: String = "Idle",
  val detectedScreen: String = "UNKNOWN",
  val fingerprint: DeviceFingerprint,
  val lastError: String = "",
  val isZoomed: Boolean = false,
  val reloadNonce: Long = 0L,
)

data class VaultRecord(
  val id: Long = 0L,
  val email: String,
  val password: String,
  val country: String,
  val dialCode: String,
  val phone: String,
  val twoFactorStatus: String,
  val twoFactorSecret: String,
  val deviceName: String,
  val emailDeletedStatus: String,
  val status: String,
  val error: String,
  val timestamp: String,
  val macUsed: String = "",
)

enum class LogLevel {
  INFO,
  SUCCESS,
  WARN,
  ERROR,
}

data class LogEntry(
  val id: String,
  val time: String,
  val tabTag: String,
  val level: LogLevel,
  val message: String,
)
