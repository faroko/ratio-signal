# Ratio signál

Mobilná aplikácia (PWA) na sledovanie pomeru akcie/zlato (S&P 500 ÷ zlato a Dow Jones ÷ zlato) a signálov investičnej stratégie s hladinami.

- **Aplikácia:** https://faroko.github.io/ratio-signal/ – aktuálne ratio, odporúčanie, fáza cyklu, mesačný vklad, graf od roku 1975 aj denný za 6 mesiacov a 2 roky, portfólio (ETF, zlato, hotovosť, nákupné ceny) s grafom vývoja hodnoty a vložených peňazí, voliteľný 4-miestny PIN.
- **Kontrola každých 30 minút:** GitHub Actions (`.github/workflows/update.yml`) stiahne ceny, uloží ich do vetvy `data` a pri prekročení hladiny pošle notifikáciu cez [ntfy](https://ntfy.sh).
- Denná história (`daily.json` vo vetve `data`) sa pri prvom behu doplní 2 roky spätne z Yahoo a potom pribúda každý pracovný deň.
- Obchody a portfólio sa ukladajú **len v telefóne** (localStorage). V repozitári sú iba trhové dáta.

## Hladiny (config.json)

| Hladina | Akcia | S&P 500 / zlato | Dow / zlato |
|---|---|---|---|
| H2 | predaj všetkých akcií za zlato (vždy všetko, čo držíš) | nad 2,54 | nad 22 |
| H1 | predaj 50 % akcií za zlato (opakované H1: polovica ETF kúpených po predošlom H1) | nad 2,39 | nad 20 |
| M | mesačný vklad do akcií, nad M do zlata | do 2,01 | do 17 |
| L1 | predaj 50 % zlata za akcie (opakované L1: polovica zlata kúpeného po predošlom L1) | 1,69 a menej | 14 a menej |
| L2 | predaj všetkého zlata za akcie (vždy všetko, čo držíš) | 1,43 a menej | 12 a menej |

Presuny (H2, H1, L1, L2) sa robia hneď pri dosiahnutí hladiny. Mesačný vklad sa riadi ratio v prvý obchodný deň mesiaca.

## Nastavenie

1. **GitHub Pages:** Settings → Pages → Deploy from a branch → `main` / `(root)` → Save.
2. **Notifikácie:**
   - nainštaluj aplikáciu **ntfy** (Google Play),
   - vymysli si dlhý tajný názov kanála, napr. `ratio-signal-` + náhodné znaky, a v ntfy sa naň prihlás (Subscribe to topic),
   - v repozitári: Settings → Secrets and variables → Actions → New repository secret, názov `NTFY_TOPIC`, hodnota = názov kanála.
3. **Prvé spustenie:** Actions → Kontrola ratio → Run workflow. Potom beží sama každých 30 minút.
4. **Inštalácia v telefóne:** otvor adresu aplikácie v Chrome → ⋮ → Inštalovať aplikáciu.

Voliteľne: secret `STOOQ_APIKEY` (kľúč zo stooq.com) pre spotovú cenu zlata. Bez neho sa použije Stooq bez kľúča a ak nefunguje, futures GC=F z Yahoo.

## Zdroje dát

- Aktuálne ceny: Yahoo Finance (^GSPC, ^DJI, EURUSD=X, SXR8.DE, SXRU.DE), zlato Stooq XAUUSD alebo Yahoo GC=F.
- História 1975–2026 (`seed/history.json`): Dow – MeasuringWorth (koniec mesiaca), S&P 500 – Shillerova databáza (mesačný priemer), zlato a EUR/USD – Stooq (koniec mesiaca).

Aplikácia nie je investičné poradenstvo; zobrazuje signály podľa vlastných pravidiel používateľa.
