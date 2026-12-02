const TZ = 'Asia/Jakarta'

export function wibNow(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).map((p) => [p.type, p.value])
  )
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) }
}

export function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// Pesanan sebelum jam cut-off boleh dijadwalkan hari ini; sesudahnya mulai besok.
export function orderWindow(cutoffHour, now = new Date()) {
  const { date, hour } = wibNow(now)
  const afterCutoff = hour >= cutoffHour
  return { today: date, afterCutoff, minDate: afterCutoff ? addDays(date, 1) : date, maxDate: addDays(date, 60) }
}
