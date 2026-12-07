// Sally wraps purchased rows in tildes when its Copy action exports the list.
export function activeSallyItems(text) {
  return text.split(/\r?\n/).map(row => row.trim())
    .filter(row => row && !/^~.*~$/.test(row)).join('\n');
}
