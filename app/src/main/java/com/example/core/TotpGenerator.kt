package com.example.core

import java.nio.ByteBuffer
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.delay

object TotpGenerator {
  private const val BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

  fun base32ToBytes(base32: String): ByteArray {
    val cleaned =
      base32
        .uppercase()
        .replace(Regex("[\\s\\-=]+"), "")

    val bits = StringBuilder(cleaned.length * 5)
    for (ch in cleaned) {
      val value = BASE32_ALPHABET.indexOf(ch)
      require(value != -1) { "Invalid Base32 character in TOTP secret: \"$ch\"" }
      bits.append(value.toString(2).padStart(5, '0'))
    }

    val byteCount = bits.length / 8
    val out = ByteArray(byteCount)
    for (i in 0 until byteCount) {
      val chunk = bits.substring(i * 8, i * 8 + 8)
      out[i] = chunk.toInt(2).toByte()
    }
    return out
  }

  fun generateTotpCodeSync(base32Secret: String, epochSeconds: Long = System.currentTimeMillis() / 1000L): String {
    val keyBytes = base32ToBytes(base32Secret)
    val counter = epochSeconds / 30L

    val counterBytes = ByteBuffer.allocate(8).putLong(counter).array()
    val mac = Mac.getInstance("HmacSHA1")
    mac.init(SecretKeySpec(keyBytes, "HmacSHA1"))
    val hmac = mac.doFinal(counterBytes)

    val offset = hmac[hmac.size - 1].toInt() and 0x0F
    val binary =
      ((hmac[offset].toInt() and 0x7F) shl 24) or
        ((hmac[offset + 1].toInt() and 0xFF) shl 16) or
        ((hmac[offset + 2].toInt() and 0xFF) shl 8) or
        (hmac[offset + 3].toInt() and 0xFF)

    return (binary % 1_000_000).toString().padStart(6, '0')
  }

  suspend fun generateTotpCode(
    base32Secret: String,
    waitFreshWindow: Boolean = true,
    onLog: ((String) -> Unit)? = null,
  ): String {
    if (waitFreshWindow) {
      val secInWindow = (System.currentTimeMillis() / 1000L) % 30L
      val remaining = 30L - secInWindow
      if (remaining <= 4L) {
        onLog?.invoke("TOTP window expiring in ${remaining}s; waiting for fresh code...")
        delay((remaining + 1L) * 1000L)
      }
    }
    return generateTotpCodeSync(base32Secret)
  }
}
