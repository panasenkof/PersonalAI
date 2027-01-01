"use strict";
// Android CalendarContract.Events requires DURATION instead of DTEND for
// *every* recurrence. CalendarProvider2.fixAllDayTime expects whole days.
// Remove this patch and buildFromSource together when Expo fixes both cases.
const fs = require("node:fs");
const path = require("node:path");
const pkg = require.resolve("expo-calendar/package.json");
const file = path.join(path.dirname(pkg),
  "android/src/main/java/expo/modules/calendar/next/domain/repositories/event/EventRepository.kt");
const source = fs.readFileSync(file, "utf8");

// Only EventInput (insert). PersAI never updates a recurrence rule.
const before = `      if (recurrence.endDate == null && recurrence.occurrence == null) {
        val eventStartDate = requireNotNull(dtStart)
        val eventEndDate = requireNotNull(dtEnd)
        val duration = (eventEndDate - eventStartDate).milliseconds.inWholeSeconds

        putNull(CalendarContract.Events.LAST_DATE)
        putNull(CalendarContract.Events.DTEND)
        put(CalendarContract.Events.DURATION, "PT\${duration}S")
      }
      put(CalendarContract.Events.RRULE, recurrence.toRuleString())`;
const after = `      val span = (requireNotNull(dtEnd) - requireNotNull(dtStart)).milliseconds
      val rule = recurrence.toRuleString()
      remove(CalendarContract.Events.DTEND)
      if (allDay == true) {
        // PersAI supplies UTC midnights, including an optional inclusive UNTIL.
        require(span.inWholeDays > 0 && span.inWholeMilliseconds % android.text.format.DateUtils.DAY_IN_MILLIS == 0L)
        put(CalendarContract.Events.DURATION, "P\${span.inWholeDays}D")
        put(CalendarContract.Events.RRULE, rule.removeSuffix("T000000Z"))
      } else {
        put(CalendarContract.Events.DURATION, "PT\${span.inWholeSeconds}S")
        put(CalendarContract.Events.RRULE, rule)
      }`;

const original = source.split(before).length - 1;
const patched = source.split(after).length - 1;
if (require(pkg).version !== "57.0.7" || original + patched !== 1) {
  throw new Error("Review expo-calendar Android recurrence handling before building PersAI.");
}
if (original) fs.writeFileSync(file, source.replace(before, after));
