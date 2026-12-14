# Nebula native Home A/B switch

## NA-01 Default live
WHEN a new profile first enters Home, THEN live high-quality native Skia B+C uses approved phase state and default motion, absent override.

## NA-02 Reversible static
WHEN a user selects OFF in Settings → Оформление чата and returns Home, THEN `StaticSkiaOrb` renders the same image-backed quality with semantic phase filament, no animated clock, without modifying conversation data.

## NA-03 Automatic safety
WHEN Android Reduce Motion, background, or low power applies, THEN automatic static overrides manual ON; screen-reader phase and real chat status remain available.

## NA-04 Persistence
WHEN app restarts or user switches tabs, THEN last selected graphics mode persists locally and only changes graphics. On storage read error Home stays static until the preference can be read.

## NA-05 Tests and future measured results
WHEN CI runs, THEN TypeScript/Jest/SkSL/Android bundle/browser QA succeed on the same commit. **Native GPU FPS, thermal and battery A/B results are NOT RUN until real-device protocol is executed.**

## NA-06 Chat appearance (owner update, 2026-12-14)

This revises NA-02 and NA-04, and supersedes the laboratory requirement in MS-03.
WHEN Settings → Оформление чата opens, THEN a single switch controls motion on this device. OFF hides all dependent controls, keeps the static B+C artwork and text, and removes all decorative chat surfaces and clocks. Removing the old lab also removes its navigation route and diagnostic toggle.
WHEN ON, THEN choose only the header, edge wave, background orb, or both. Show brightness for effects and motion only for the background orb. Save immediately, retain selections on OFF/ON and Back, read the existing live/static key. On read failure remain still and offer retry. On failed writes show an error and restore the last saved value.
WHEN a real conversation changes phase, THEN listening uses upward blue ripples, transcription inward violet bands, thinking orbiting emerald lines and replies a downward gold wave. Dim and freeze the background during replies, extinguish the edge at rest. No new layout, audio, simulated scenarios or changes to chat actions. Keep the existing artwork in an empty chat.
WHEN locked, hidden or off-screen, THEN remove native surfaces. System reduced motion and power saver take priority over ON without overwriting it. Long history, keyboard and reading must not start decorative motion over text.

CHAT-FIRST: YES for feedback in the existing conversation. Device appearance belongs in the existing SettingsDetail route.
Benchmark: N/A, implementing the approved second prototype. Reference checks use the project Nebula contract, React Native AccessibilityInfo and Expo Battery on SDK 57.
C0-A PASS (main 6b1753c8, open entry changes #562–565 checked). Extend visualPreference on the same device-only key. One writer in Settings, consumers in Home. No user content, permissions, model calls, backup, index or ACL changes. Reversible selections, ordered writes and safe defaults cover navigation and storage races.

C3-B PASS, SIMPLIFIED. The lab route, instrumentation and diagnostic controls were removed. SettingsDetail is the only editor. All Home surfaces share the same preference, phase and OS motion policy. The native SQLite key, B+C artwork, chat writer and history remain in place. No new data path, permissions or dependencies on memory. Physical checks are tracked in Plans/PHYSICAL_ACCEPTANCE_DEBT.md, C3.
