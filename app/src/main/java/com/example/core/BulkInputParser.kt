package com.example.core

import com.example.model.BulkEntry
import com.example.model.CountryCode
import com.example.model.FormattedPhone
import kotlin.random.Random

object BulkInputParser {
  private val EMAIL_REGEX = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
  private val SPLIT_REGEX = Regex("[|,\\t;:]+")
  private val NON_PHONE_CHARS = Regex("[^\\d+]")

  /**
   * Parses bulk lines provided by the user.
   * Supports:
   *   user@mailto.plus
   *   user@mailto.plus|01712345678
   *   user@mailto.plus,01712345678
   *   user@mailto.plus:01712345678
   * Never creates or invents random email addresses.
   */
  fun parseBulkEntries(rawText: String?): List<BulkEntry> {
    if (rawText.isNullOrBlank()) return emptyList()

    val lines =
      rawText
        .split(Regex("\\r?\\n"))
        .map { it.trim() }
        .filter { it.isNotEmpty() }

    val entries = mutableListOf<BulkEntry>()
    val seen = HashSet<String>()

    for (line in lines) {
      val parts = line.split(SPLIT_REGEX).map { it.trim() }.filter { it.isNotEmpty() }
      val email = parts.firstOrNull()?.lowercase().orEmpty()
      val customPhone = if (parts.size > 1) parts[1].replace(NON_PHONE_CHARS, "") else ""

      if (!EMAIL_REGEX.matches(email)) continue
      if (!seen.add(email)) continue

      entries.add(BulkEntry(email = email, customPhone = customPhone))
    }

    return entries
  }

  fun formatPhoneForCountry(
    countryCode: CountryCode,
    customPhone: String = "",
    random: Random = Random.Default,
  ): FormattedPhone {
    if (customPhone.isNotBlank()) {
      val local = customPhone.replace(Regex("^\\+?"), "")
      val full =
        if (customPhone.startsWith("+")) {
          customPhone
        } else {
          "${countryCode.dialCode}${customPhone.replace(Regex("^0+"), "")}"
        }
      return FormattedPhone(
        country = countryCode.code,
        countryName = countryCode.countryName,
        dialCode = countryCode.dialCode,
        localNumber = local,
        fullNumber = full,
      )
    }

    fun randDigits(len: Int): String = buildString(len) {
      repeat(len) { append(random.nextInt(10)) }
    }

    val localNumber =
      when (countryCode) {
        CountryCode.BD -> {
          val prefixes = listOf("013", "014", "015", "016", "017", "018", "019")
          "${prefixes[random.nextInt(prefixes.size)]}${randDigits(8)}"
        }
        CountryCode.US -> {
          val areaCodes = listOf("310", "415", "646", "312", "404", "206", "512")
          "${areaCodes[random.nextInt(areaCodes.size)]}555${randDigits(4)}"
        }
        CountryCode.CA -> {
          val areaCodes = listOf("416", "647", "514", "604", "403", "587")
          "${areaCodes[random.nextInt(areaCodes.size)]}555${randDigits(4)}"
        }
        CountryCode.JP -> {
          val prefixes = listOf("070", "080", "090")
          "${prefixes[random.nextInt(prefixes.size)]}${randDigits(8)}"
        }
      }

    return FormattedPhone(
      country = countryCode.code,
      countryName = countryCode.countryName,
      dialCode = countryCode.dialCode,
      localNumber = localNumber,
      fullNumber = "${countryCode.dialCode}${localNumber.replace(Regex("^0+"), "")}",
    )
  }
}
