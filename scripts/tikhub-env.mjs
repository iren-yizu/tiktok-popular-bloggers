export function envValue(text, name) {
  const line = String(text).split(/\r?\n/).find((item) => item.startsWith(`${name}=`));
  if (!line) throw new Error(`Missing ${name} in environment file`);
  const value = line.slice(name.length + 1).trim();
  if (!value) throw new Error(`Missing ${name} in environment file`);
  return value;
}
