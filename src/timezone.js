// The school's day runs on Indian time. The server (Render) keeps UTC time by default, which is 5 hours 30 minutes behind: from midnight to
// 5:30 am in India it would still be "yesterday" on the server, so a date the browser sends as today was refused as a date in the future,
// and the dates and times saved in the records were off. Import this first, before anything uses a date.
// APP_TIMEZONE sets another zone, e.g. APP_TIMEZONE=Asia/Dubai.

process.env.TZ = process.env.APP_TIMEZONE || 'Asia/Kolkata';
