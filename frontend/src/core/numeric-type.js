// Numeric result columns (integer, decimal, double and the sized kinds of table schemas) are shown right-aligned, as the reference product does.
const NUMERIC = /^(tinyint|smallint|int|integer|bigint|long|float|double|real|decimal|numeric|number)\b/i;
export const isNumericType = type => typeof type === 'string' && NUMERIC.test(type.trim());
export const numClass = type => isNumericType(type) ? ' class="num"' : '';
