/** Every file in what somebody dropped, folders opened. Hidden files inside folders, such as .DS_Store, are left out. */
export async function filesIn(transfer, limit) {
  // Entries must be taken before the first await: the browser empties the drop after that.
  const loose = [...transfer.files];
  const entries = [...transfer.items].filter((item) => item.kind === 'file').map((item) => item.webkitGetAsEntry());
  if (!entries.some((entry) => entry?.isDirectory)) return loose;

  const files = [];
  const open = async (entry) => {
    if (entry.isFile) files.push(await new Promise((resolve, reject) => entry.file(resolve, reject)));
    // Each file is paid for, and a folder can hold thousands without anybody noticing.
    if (files.length > limit) throw new Error(`That folder has more than ${limit} files, so none was checked. Drop fewer at a time.`);
    if (!entry.isDirectory) return;
    const reader = entry.createReader();
    const inside = [];
    // A browser lists a folder in batches, and an empty one means the end.
    for (let batch; !batch || batch.length; inside.push(...batch)) batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    for (const child of inside.sort((a, b) => a.name.localeCompare(b.name))) if (!child.name.startsWith('.')) await open(child);
  };
  for (const entry of entries) if (entry) await open(entry);
  if (!files.length) throw new Error('That folder has no files.');
  return files;
}
