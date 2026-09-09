const equivalentTypes = {
  text: ['text', '1'],
  number: ['number', '2'],
  select: ['select', 'single_select', '3'],
  datetime: ['datetime', 'date', '5'],
};

function actualStyleValue(field, key) {
  const sources = [field.style, field.property?.style, field.property];
  for (const source of sources) {
    if (source && source[key] !== undefined) return source[key];
  }
  return undefined;
}

function actualFieldValue(field, key) {
  const sources = [field, field.property];
  for (const source of sources) {
    if (source && source[key] !== undefined) return source[key];
  }
  return undefined;
}

function actualOptionNames(field) {
  const options = field.options || field.property?.options || [];
  return options.map((option) => String(option?.name || '').trim());
}

function actualTypeMatches(actualType, expectedType) {
  const allowedValues = equivalentTypes[expectedType] || [expectedType];
  return allowedValues.includes(String(actualType));
}

function fieldErrors(field, expected, tableName) {
  const prefix = `${tableName}.${expected.name}`;
  const errors = [];
  if (!actualTypeMatches(field.type, expected.type)) {
    errors.push(`${prefix}：type 应为 ${expected.type}，实际为 ${String(field.type)}`);
  }
  for (const [key, expectedValue] of Object.entries(expected.style || {})) {
    const actualValue = actualStyleValue(field, key);
    if (actualValue !== expectedValue) {
      errors.push(`${prefix}：style.${key} 应为 ${expectedValue}，实际为 ${String(actualValue)}`);
    }
  }
  if (expected.options) {
    const expectedNames = expected.options.map((option) => option.name);
    const actualNames = actualOptionNames(field);
    if (actualNames.join('\u0000') !== expectedNames.join('\u0000')) {
      errors.push(`${prefix}：select options 应为 ${expectedNames.join('、')}，实际为 ${actualNames.join('、')}`);
    }
  }
  if (expected.multiple !== undefined) {
    const actualMultiple = actualFieldValue(field, 'multiple');
    if (actualMultiple !== expected.multiple) {
      errors.push(`${prefix}：multiple 应为 ${expected.multiple}，实际为 ${String(actualMultiple)}`);
    }
  }
  return errors;
}

export function schemaDefinitionErrors(actualFields, expectedFields, tableName) {
  const actualByName = new Map(actualFields.map((field) => [field.name, field]));
  return expectedFields.flatMap((expected) => {
    const actual = actualByName.get(expected.name);
    return actual ? fieldErrors(actual, expected, tableName) : [];
  });
}
