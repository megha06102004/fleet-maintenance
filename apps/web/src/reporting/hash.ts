const pageNumber = /^(?:[1-9][0-9]{0,2}|1000)$/;

export const reportLimit = 25;
export const maxPage = 1000;

export function parseReportHash(hash: string, kind: 'dashboard' | 'alerts') {
  const match = new RegExp(`^#/${kind}(?:\\?([\\s\\S]*))?$`).exec(hash);
  if (!match) return null;
  const raw = match[1] ?? '';
  let invalid = false;
  try {
    if (decodeURIComponent(raw).includes('\0')) invalid = true;
  } catch {
    invalid = true;
  }
  const params = new URLSearchParams(invalid ? '' : raw);
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) invalid = true;
  let page = 1;
  if (!invalid) {
    for (const [key, value] of params) {
      if (key === 'page' && pageNumber.test(value)) page = Number(value);
      else if (key === 'limit' && value === String(reportLimit)) continue;
      else invalid = true;
    }
  }
  if (invalid) page = 1;
  return { page, canonical: page === 1 ? `#/${kind}` : `#/${kind}?page=${page}` };
}
