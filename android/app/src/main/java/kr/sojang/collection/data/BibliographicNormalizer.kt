package kr.sojang.collection.data

import java.text.Normalizer

data class ImprintInfo(val publisher: String, val imprint: String)

object BibliographicNormalizer {
    private val imprintPublishers = linkedMapOf(
        "S코믹스" to "소미미디어", "S노벨" to "소미미디어", "SL코믹" to "소미미디어",
        "시프트코믹스" to "YNK미디어", "시프트노벨" to "YNK미디어",
        "미우" to "대원씨아이", "NT노벨" to "대원씨아이", "영코믹스" to "영컴",
        "익스트림 노벨" to "학산문화사", "학산코믹스" to "학산문화사",
        "L노벨" to "디앤씨미디어", "L코믹스" to "디앤씨미디어",
        "J노벨" to "서울문화사", "J코믹스" to "서울문화사"
    )
    private val editionWords = listOf("완전판", "합본판", "애장판", "신장판", "개정판", "특장판", "특별판", "한정판", "소장판", "문고판")
    private val explicitVolume = Regex("""(?i)(?:\s*(?:제\s*)?\d{1,3}\s*권|\s+vol(?:ume)?\.?\s*\d{1,3}|[\s._:-]+(?:상권?|중권?|하권?|전편|중편|후편|Ⅰ|Ⅱ|Ⅲ|Ⅳ|Ⅴ))\s*(?:[-–—:].*)?$""")
    private val bareVolume = Regex("""[\s._:-]+\d{1,3}\s*$""")

    fun imprint(title: String, publisher: String = ""): ImprintInfo {
        val registered = imprintPublishers.keys.firstOrNull { title.contains(it, ignoreCase = true) }.orEmpty()
        val inferred = Regex("""(?i)\s[-–—:]\s*([A-Za-z가-힣0-9& ]{1,30}(?:코믹스|노벨|comics))\s*$""").find(title)?.groupValues?.get(1)?.trim().orEmpty()
        val label = registered.ifBlank { inferred }
        return ImprintInfo(publisher.ifBlank { imprintPublishers[label].orEmpty() }, label)
    }

    fun seriesTitle(value: String): String {
        var result = Normalizer.normalize(value, Normalizer.Form.NFKC).trim()
        imprintPublishers.keys.forEach { result = result.replace(Regex("""(?i)\s*[-–—:]?\s*${Regex.escape(it)}\s*$"""), "") }
        result = result.replace(Regex("""(?i)\s[-–—:]\s*[A-Za-z가-힣0-9& ]{1,30}(?:코믹스|노벨|comics)\s*$"""), "")
        editionWords.forEach { result = result.replace(it, " ") }
        result = result.replace(explicitVolume, "").replace(bareVolume, "")
        return result.replace(Regex("\\s+"), " ").trim().trimEnd('-', '–', '—', ':').trim()
    }

    fun seriesKey(value: String): String = Normalizer.normalize(seriesTitle(value), Normalizer.Form.NFKC)
        .lowercase().replace(Regex("[\\s·・:：.!?,'’\"()\\[\\]_-]+"), "")

    fun creatorKey(value: String): String = Normalizer.normalize(value.substringBefore('(').substringBefore(',').trim(), Normalizer.Form.NFKC)
        .lowercase().replace(Regex("\\s+"), "")
}
