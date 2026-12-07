export function isDatabaseName(name: string | undefined): name is string {
  return !!name && name.length <= 63 && !/[^a-zA-Z0-9_-]/.test(name) && !/^(admin|local|config)$/i.test(name);
}