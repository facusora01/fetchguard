/** What the system or Git keeps for itself, which nobody wrote for an AI to read. */
const SKIPPED = new Set(['.git', '.DS_Store', 'Thumbs.db', 'desktop.ini']);

const promise = (object, method) => new Promise((resolve, reject) => object[method](resolve, reject));

/**
 * Every file in what somebody dropped, with all the folders inside opened. Each one has its path as its name,
 * and is only opened when its turn comes. A folder that cannot be listed stays in the result, so that it is not missed in silence.
 */
export async function filesIn(transfer) {
  // Everything must be taken before the first await: the browser empties the drop after that.
  const dropped = [...transfer.items].filter((item) => item.kind === 'file').map((item) => ({ entry: item.webkitGetAsEntry(), file: item.getAsFile() }));
  const files = [];
  const add = async (entry, path) => {
    if (!entry.isDirectory) return files.push({ name: path, open: () => promise(entry, 'file') });
    try {
      const reader = entry.createReader();
      const inside = [];
      // A browser lists a folder in batches, and an empty one means the end.
      for (let batch; !batch || batch.length; inside.push(...batch)) batch = await promise(reader, 'readEntries');
      for (const child of inside.sort((a, b) => a.name.localeCompare(b.name))) if (!SKIPPED.has(child.name)) await add(child, `${path}/${child.name}`);
    } catch (error) {
      files.push({ name: `${path}/`, open: () => Promise.reject(error) });
    }
  };
  for (const { entry, file } of dropped) {
    if (entry?.isDirectory) await add(entry, entry.name);
    else if (file) files.push({ name: file.name, open: async () => file });
  }
  return files;
}
