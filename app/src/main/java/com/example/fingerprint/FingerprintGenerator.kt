package com.example.fingerprint

import com.example.data.VaultRepository
import com.example.model.CountryCode
import com.example.model.DeviceFingerprint
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class FingerprintGenerator(
  private val repository: VaultRepository? = null,
) {
  private val random = SecureRandom()
  private val mutex = Mutex()

  private val blacklistedMacs = ConcurrentHashMap.newKeySet<String>()
  private val blacklistedDeviceIds = ConcurrentHashMap.newKeySet<String>()
  private val blacklistedSignatures = ConcurrentHashMap.newKeySet<String>()
  @Volatile private var loadedFromDb = false

  private data class DeviceProfile(
    val model: String,
    val androidVersion: String,
    val buildId: String,
    val screenWidth: Int,
    val screenHeight: Int,
    val pixelRatio: Double,
    val webglVendor: String,
    val webglRenderer: String,
    val cores: Int,
    val memoryGb: Int,
  )

  private val profiles =
    listOf(
      DeviceProfile("Pixel 9 Pro", "15", "AP3A.241105.008", 412, 915, 2.625, "ARM", "Mali-G715 MC7", 8, 12),
      DeviceProfile("Pixel 8", "14", "UQ1A.240205.004", 412, 915, 2.625, "ARM", "Mali-G715", 8, 8),
      DeviceProfile("SM-S928B", "14", "UP1A.231005.007", 384, 854, 3.0, "Qualcomm", "Adreno (TM) 750", 8, 12),
      DeviceProfile("SM-S918U", "14", "UP1A.231005.007", 360, 800, 3.0, "Qualcomm", "Adreno (TM) 740", 8, 8),
      DeviceProfile("CPH2581", "14", "UKQ1.230924.001", 412, 919, 3.0, "Qualcomm", "Adreno (TM) 750", 8, 16),
      DeviceProfile("23127PN0CG", "14", "UKQ1.231003.002", 393, 873, 3.0, "Qualcomm", "Adreno (TM) 750", 8, 12),
      DeviceProfile("SM-A556E", "14", "UP1A.231005.007", 384, 854, 2.625, "ARM", "Xclipse 530", 8, 8),
      DeviceProfile("Pixel 7a", "14", "AP2A.240905.003", 412, 915, 2.625, "ARM", "Mali-G710 MC7", 8, 8),
      DeviceProfile("24030PN60G", "14", "UKQ1.231003.002", 393, 873, 3.0, "Qualcomm", "Adreno (TM) 750", 8, 12),
      DeviceProfile("XQ-EC72", "14", "69.0.A.2.45", 384, 854, 2.8, "Qualcomm", "Adreno (TM) 750", 8, 12),
    )

  private val chromeVersions =
    listOf(
      "128.0.6613.146",
      "129.0.6668.100",
      "130.0.6723.107",
      "131.0.6778.135",
      "132.0.6834.163",
      "133.0.6943.49",
      "134.0.6998.95",
      "135.0.7049.79",
    )

  private val timezonesByCountry =
    mapOf(
      CountryCode.US to listOf("America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"),
      CountryCode.CA to listOf("America/Toronto", "America/Vancouver", "America/Edmonton", "America/Montreal"),
      CountryCode.BD to listOf("Asia/Dhaka"),
      CountryCode.JP to listOf("Asia/Tokyo"),
    )

  suspend fun ensureLoaded() {
    if (loadedFromDb || repository == null) return
    mutex.withLock {
      if (!loadedFromDb) {
        blacklistedMacs.addAll(repository.loadBlacklistedMacs())
        blacklistedDeviceIds.addAll(repository.loadBlacklistedDeviceIds())
        blacklistedSignatures.addAll(repository.loadBlacklistedSignatures())
        loadedFromDb = true
      }
    }
  }

  fun generateMacAddress(): String {
    val bytes = ByteArray(6)
    random.nextBytes(bytes)
    // Locally administered (bit 1 = 1), unicast (bit 0 = 0)
    bytes[0] = ((bytes[0].toInt() and 0xFC) or 0x02).toByte()
    return bytes.joinToString(":") { "%02X".format(it.toInt() and 0xFF) }
  }

  fun generateDeviceId(): String {
    val raw = UUID.randomUUID().toString().replace("-", "")
    return raw.substring(0, 16)
  }

  fun generateImmediateSync(country: CountryCode = CountryCode.US): DeviceFingerprint {
    val profile = profiles[random.nextInt(profiles.size)]
    val chromeVer = chromeVersions[random.nextInt(chromeVersions.size)]
    val tzPool = timezonesByCountry[country] ?: listOf("America/New_York")
    val tz = tzPool[random.nextInt(tzPool.size)]
    val mac = generateMacAddress()
    val devId = generateDeviceId()
    val ua =
      "Mozilla/5.0 (Linux; Android ${profile.androidVersion}; ${profile.model} Build/${profile.buildId}) " +
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$chromeVer Mobile Safari/537.36"
    val widthJitter = profile.screenWidth + random.nextInt(3) - 1
    val heightJitter = profile.screenHeight + random.nextInt(5) - 2
    val canvasSeed = (random.nextLong() and 0x7FFF_FFFF_FFFFL).coerceAtLeast(1000L)

    val fp =
      DeviceFingerprint(
        id = devId,
        macAddress = mac,
        userAgent = ua,
        deviceModel = profile.model,
        platform = "Linux armv8l",
        screenWidth = widthJitter,
        screenHeight = heightJitter,
        pixelRatio = profile.pixelRatio,
        timezone = tz,
        webglVendor = profile.webglVendor,
        webglRenderer = profile.webglRenderer,
        canvasNoiseSeed = canvasSeed,
        hardwareConcurrency = profile.cores,
        deviceMemoryGb = profile.memoryGb,
      )
    blacklistedMacs.add(fp.macAddress)
    blacklistedDeviceIds.add(fp.id)
    blacklistedSignatures.add(fp.signatureKey())
    return fp
  }

  suspend fun generateFreshFingerprint(
    country: CountryCode = CountryCode.US,
    blacklistPrevious: DeviceFingerprint? = null,
  ): DeviceFingerprint {
    ensureLoaded()

    if (blacklistPrevious != null) {
      blacklist(blacklistPrevious)
    }

    return mutex.withLock {
      var candidate: DeviceFingerprint
      var attempts = 0
      do {
        attempts += 1
        val profile = profiles[random.nextInt(profiles.size)]
        val chromeVer = chromeVersions[random.nextInt(chromeVersions.size)]
        val tzPool = timezonesByCountry[country] ?: listOf("America/New_York")
        val tz = tzPool[random.nextInt(tzPool.size)]
        val mac = generateMacAddress()
        val devId = generateDeviceId()
        val ua =
          "Mozilla/5.0 (Linux; Android ${profile.androidVersion}; ${profile.model} Build/${profile.buildId}) " +
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$chromeVer Mobile Safari/537.36"

        val widthJitter = profile.screenWidth + random.nextInt(3) - 1
        val heightJitter = profile.screenHeight + random.nextInt(5) - 2
        val canvasSeed = (random.nextLong() and 0x7FFF_FFFF_FFFFL).coerceAtLeast(1000L)

        candidate =
          DeviceFingerprint(
            id = devId,
            macAddress = mac,
            userAgent = ua,
            deviceModel = profile.model,
            platform = "Linux armv8l",
            screenWidth = widthJitter,
            screenHeight = heightJitter,
            pixelRatio = profile.pixelRatio,
            timezone = tz,
            webglVendor = profile.webglVendor,
            webglRenderer = profile.webglRenderer,
            canvasNoiseSeed = canvasSeed,
            hardwareConcurrency = profile.cores,
            deviceMemoryGb = profile.memoryGb,
          )
      } while (
        attempts < 50 &&
          (blacklistedMacs.contains(candidate.macAddress) ||
            blacklistedDeviceIds.contains(candidate.id) ||
            blacklistedSignatures.contains(candidate.signatureKey()))
      )

      // Reserve immediately so 4 concurrent tabs never get colliding fingerprints
      blacklistedMacs.add(candidate.macAddress)
      blacklistedDeviceIds.add(candidate.id)
      blacklistedSignatures.add(candidate.signatureKey())
      repository?.blacklistFingerprint(candidate)
      candidate
    }
  }

  suspend fun blacklist(fp: DeviceFingerprint) {
    blacklistedMacs.add(fp.macAddress)
    blacklistedDeviceIds.add(fp.id)
    blacklistedSignatures.add(fp.signatureKey())
    repository?.blacklistFingerprint(fp)
  }

  fun isBlacklisted(fp: DeviceFingerprint): Boolean {
    return blacklistedMacs.contains(fp.macAddress) ||
      blacklistedDeviceIds.contains(fp.id) ||
      blacklistedSignatures.contains(fp.signatureKey())
  }

  fun blacklistSize(): Int = blacklistedSignatures.size
}
