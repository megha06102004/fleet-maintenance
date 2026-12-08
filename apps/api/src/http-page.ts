export function numberedPageOptions(url: string) {
  const start = url.indexOf('?');
  const query = start === -1 ? '' : url.slice(start);
  try {
    if (decodeURIComponent(query).includes('\0')) return null;
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
  const values = new Map<string, number>();
  for (const [key, value] of new URLSearchParams(query)) {
    if ((key !== 'page' && key !== 'limit') || values.has(key) || !/^[1-9][0-9]{0,3}$(?![\s\S])/.test(value)) return null;
    const number = Number(value);
    if (number > (key === 'page' ? 1000 : 100)) return null;
    values.set(key, number);
  }
  return { page: values.get('page') ?? 1, limit: values.get('limit') ?? 25 };
}
