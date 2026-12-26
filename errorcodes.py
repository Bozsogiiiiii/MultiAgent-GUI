#!/usr/bin/env python3

from __future__ import annotations

import re

# (code, pattern, title, explanation). First match wins, so specific rules come first.
def _status(code: str) -> str:
    context = r"(?:^\W*|\b(?:HTTP(?:/\d(?:\.\d)?)?|status(?:[ _]?code)?|API Error|error|code|with|returned)\b[\s:=#\"'(\[]*)"
    return rf"{context}{code}\b(?!\s*ms\b)"


_RULES: tuple[tuple[str, str, str, str], ...] = (
    ("MC-LIMIT", r"usage limit|hit your (?:\w+ )?limit|(?:5.?hour|weekly|daily|monthly) limit|limit reached|insufficient_quota|quota (?:exceeded|exhausted)|exceeded your (?:current )?quota|RESOURCE_EXHAUSTED",
     "Elfogyott a kereted", "Ennél a fióknál vagy szolgáltatónál elérted a használati limitet. Várd meg a keret megújulását, vagy válts másik fiókra/modellre (Beállítások → Routing)."),
    ("HTTP 402", _status("402") + r"|payment required|insufficient (?:credit|balance|funds)|credit balance is too low",
     "Nincs elég egyenleg", "A szolgáltatónál elfogyott a kredit. Töltsd fel az egyenleget, vagy válassz másik modellt."),
    ("HTTP 429", _status("429") + r"|rate.?limit|too many requests",
     "Túl sok kérés", "Rövid idő alatt túl sok kérés ment ki. Várj egy-két percet, majd próbáld újra."),
    ("HTTP 401", _status("401") + r"|unauthorized|authentication_error|invalid (?:x-)?api.?key|token (?:has )?expired|please run /login",
     "Sikertelen azonosítás", "Az API kulcs hibás vagy lejárt a bejelentkezés. Ellenőrizd a kulcsot, vagy jelentkezz be újra (Beállítások → Accounts / API)."),
    ("HTTP 403", _status("403") + r"|forbidden|permission_error",
     "Nincs jogosultság", "A fiókodnak nincs hozzáférése ehhez a modellhez vagy szolgáltatáshoz."),
    ("MC-CONTEXT", _status("413") + r"|context.?length|prompt is too long|request_too_large|maximum context|too many tokens",
     "Túl hosszú a beszélgetés", "A kérés nem fér bele a modell kontextusába. Indíts új beszélgetést, küldj rövidebb szöveget, vagy válassz nagyobb kontextusú modellt."),
    ("HTTP 404", _status("404") + r"|not_found_error|model.{0,40}(?:not found|does not exist|not supported)",
     "A modell nem található", "A kiválasztott modell nem létezik vagy már nem elérhető ennél a szolgáltatónál. Válassz másikat."),
    ("HTTP 529", _status("529") + r"|overloaded",
     "Túlterhelt szolgáltató", "A szolgáltató szerverei most leterheltek. Próbáld újra pár perc múlva."),
    ("HTTP 500", _status("500") + r"|internal server error|api_error",
     "Szolgáltatói hiba", "A szolgáltatónál belső hiba történt. Ez nem a te géped hibája; próbáld újra."),
    ("HTTP 502/503", _status("50[23]") + r"|bad gateway|service unavailable",
     "A szolgáltatás nem elérhető", "A szolgáltató vagy a router átmenetileg nem válaszol. Próbáld újra később."),
    ("MC-TIMEOUT", _status("504") + r"|timed? ?out|ETIMEDOUT",
     "Időtúllépés", "A modell nem válaszolt időben. Próbáld újra, vagy válassz gyorsabb modellt."),
    ("MC-NETWORK", r"ECONNREFUSED|ECONNRESET|ENOTFOUND|connection (?:error|refused|reset)|fetch failed|unable to connect|getaddrinfo",
     "Nincs kapcsolat", "Nem sikerült elérni a szolgáltatót vagy a helyi routert (CCR). Ellenőrizd az internetet, és indítsd újra az appot."),
    ("MC-CLI", r"Failed to launch Claude CLI|CLI not found",
     "A Claude CLI nem indul", "A Claude Code parancssori program hiányzik vagy nem indítható. Telepítsd újra."),
    ("HTTP 400", _status("400") + r"|invalid_request_error|bad request",
     "Hibás kérés", "A szolgáltató nem fogadta el a kérést — gyakran nem támogatott funkció ennél a modellnél. Próbálj másik modellt."),
)

_COMPILED = tuple((code, re.compile(rx, re.IGNORECASE), title, text) for code, rx, title, text in _RULES)


def classify(message: str) -> dict[str, str]:
    for code, pattern, title, text in _COMPILED:
        if pattern.search(message or ""):
            return {"code": code, "title": title, "text": text}
    return {
        "code": "MC-UNKNOWN",
        "title": "Ismeretlen hiba",
        "text": "Ezt a hibát még nem ismerjük. A „Hiba jelentése” gombbal küldd el a fejlesztőnek.",
    }
