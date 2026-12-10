// Защита данных: открытого режима нет — всегда вход по паролю, а на ноутбуке ещё и шифрование диска.
const lockNow = async () => {
  // Идёт запись: запрём, когда она сохранится (record-guard.js), иначе она пропала бы.
  if (recordingNow()) { guard.lockLater = true; return; }
  const info = await api('/api/lock');
  if (!info.encrypted && !info.password) return;
  await flushSave().catch(() => {});
  await lockApi('lock');
  location.reload();
};
