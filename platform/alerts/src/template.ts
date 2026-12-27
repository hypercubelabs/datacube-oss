// Customize alert template: subject and body with reference variables ({{ALERT_NAME}}, {{ALERT_STATUS}}...) and those of the query result
// ({{QUERY_RESULT_VALUE}}}, {{QUERY_RESULT_ROWS}}, {{QUERY_RESULT_COLS}}, {{QUERY_RESULT_TABLE}}, R2A ALR-14). The evaluation does not keep values (only the digest):
// the results are read from the result of the evaluation run at the time of sending, as who has enfilarou (the alert owner), and never stay in history.
import { Refusal } from '@datacube/contracts-ts';
import type { Alert, AlertCondition, AlertNotification, TypedValue } from '@datacube/contracts-ts';

export const ALERT_VARIABLES = ['ALERT_NAME', 'ALERT_STATUS', 'ALERT_URL', 'ALERT_CONDITION', 'ALERT_THRESHOLD', 'ALERT_COLUMN'] as const;
export const RESULT_VARIABLES = ['QUERY_RESULT_VALUE', 'QUERY_RESULT_ROWS', 'QUERY_RESULT_COLS', 'QUERY_RESULT_TABLE'] as const;
export const TEMPLATE_VARIABLES = [...ALERT_VARIABLES, ...RESULT_VARIABLES] as const;
/** As in the reference, the table and the lines of the result go to the first hundred. */
export const RESULT_ROWS_LIMIT = 100;
/** The body's limit has already been filled (text) and the HTML part of the e-mail. */
export const FILLED_BODY_MAX = 32000;
export const FILLED_HTML_MAX = 128000;
const VARIABLE = /\{\{\s*([A-Za-z_]+)\s*\}\}/g;
const TABLE = /\{\{\s*QUERY_RESULT_TABLE\s*\}\}/;
const OPERATORS: Record<AlertCondition['operator'], string> = { '>': '>', '<': '<', '=': '=', '!=': '!=', '>=': '>=', '<=': '<=', is_null: 'is NULL', is_not_null: 'is not NULL', changed: 'value changed' };
const literal = (value: TypedValue | null | undefined) => !value || value.type === 'null' ? 'NULL' : String(value.value);
const cell = (value: TypedValue | null | undefined): string | null => !value || value.type === 'null' ? null : String(value.value);

/** What the notification shows of the result: the value evaluated (with the aggregation of the condition), columns and first rows. */
export interface ResultValues { value: TypedValue | null; columns: string[]; rows: Array<Array<TypedValue | null>> }
/** The model uses some variable of the result (only then does the upload read the run result). */
export const usesResult = (template: AlertNotification['template'] | undefined): boolean => !!template && [template.subject, template.body].some(text => [...text.matchAll(VARIABLE)].some(([, name]) => (RESULT_VARIABLES as readonly string[]).includes(name!)));

/** Refuse unknown variable and control character (outline break and tabulation in the body) while saving alert. */
export function checkTemplate(template: AlertNotification['template']): void {
  if (!template) return;
  const bad = (field: 'subject' | 'body') => new Refusal(400, 'invalid_schema', [{ field: `notification.template.${field}`, reason: 'invalid' }]);
  if (!template.subject.trim() || /[\u0000-\u001f\u007f]/.test(template.subject)) throw bad('subject');
  if (!template.body.trim() || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(template.body.replaceAll('\r\n', '\n'))) throw bad('body');
  for (const field of ['subject', 'body'] as const) for (const [, name] of template[field].matchAll(VARIABLE)) if (!(TEMPLATE_VARIABLES as readonly string[]).includes(name!)) throw bad(field);
  // The HTML table only fits the body; in the subject, a line, it has no way to appear.
  if (TABLE.test(template.subject)) throw bad('subject');
}

const html = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
/** Text table (Slack, webhook and the text part of e-mail): header and one line per record, columns separated by " . . " */
function textTable(result: ResultValues): string {
  const line = (cells: Array<string | null>) => cells.map(v => (v ?? 'NULL').replace(/[\r\n\t]+/g, ' ')).join(' | ');
  return [line(result.columns), ...result.rows.map(row => line(row.map(cell)))].join('\n');
}
/** QUERY_RESULT_TABLE HTML table (the query result HTML table) only e-mail shows HTML. All value is escaped. */
function htmlTable(result: ResultValues): string {
  const head = result.columns.map(c => `<th style="border:1px solid #ccc;padding:4px;text-align:left">${html(c)}</th>`).join('');
  const body = result.rows.map(row => `<tr>${row.map(v => `<td style="border:1px solid #ccc;padding:4px">${html(cell(v) ?? 'NULL')}</td>`).join('')}</tr>`).join('');
  return `<table style="border-collapse:collapse"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/**
 * * Alert notification event: the default (name, state, link) and, with template, subject and body already filled. `event` is that of the evaluation
 * (triggered or back to OK); without it it is worth the current state. With QUERY_RESULT_TABLE the e-mail also wins the HTML part, with the text of the escaped model.
 */
export function alertNotificationEvent(alert: Alert, link: string, extra: { event?: 'triggered' | 'ok'; result?: ResultValues | null } = {}): { name: string; state: string; link: string; subject?: string; body?: string; html?: string } {
  const state = extra.event ?? alert.status ?? alert.state;
  const event = { name: alert.name, state, link };
  const template = alert.notification?.template;
  if (!template) return event;
  const c = alert.condition, r = extra.result ?? null;
  const objects = r ? r.rows.map(row => Object.fromEntries(r.columns.map((name, index) => [name, cell(row[index])]))) : [];
  const values: Record<string, string> = {
    ALERT_NAME: alert.name, ALERT_STATUS: state.toUpperCase(), ALERT_URL: link, ALERT_COLUMN: c.column,
    ALERT_CONDITION: OPERATORS[c.operator], ALERT_THRESHOLD: c.threshold ? c.threshold.column : literal(c.value),
    QUERY_RESULT_VALUE: r ? literal(r.value) : '', QUERY_RESULT_ROWS: JSON.stringify(objects), QUERY_RESULT_COLS: JSON.stringify(r ? r.columns : []),
    QUERY_RESULT_TABLE: r ? textTable(r) : '',
  };
  const fill = (text: string) => text.replace(VARIABLE, (whole, name: string) => values[name] ?? whole);
  const source = template.body.replaceAll('\r\n', '\n');
  const filled = { ...event, subject: fill(template.subject).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200), body: fill(source).slice(0, FILLED_BODY_MAX) };
  if (!TABLE.test(source)) return filled;
  // Part HTML: the text of the model and the escaped values, line breaks as <br>, and table HTML in place of the variable.
  const htmlBody = source.split(new RegExp(TABLE.source, 'g')).map(part => html(fill(part)).replaceAll('\n', '<br>')).join(r ? htmlTable(r) : '');
  return htmlBody.length <= FILLED_HTML_MAX ? { ...filled, html: htmlBody } : filled;
}
