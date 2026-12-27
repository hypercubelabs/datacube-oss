import { zip } from './archive.ts';
import type { NotebookDocument } from '@datacube/contracts-ts';

export type NotebookExportFormat = 'source' | 'ipynb' | 'html' | 'dbc' | 'rmd';
const escape = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Only the authorized document. Execution outputs are private and are not part of the file. */
export function exportNotebook(doc: NotebookDocument, format: NotebookExportFormat) {
  const name = doc.asset.name.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 100) || 'notebook';
  if (format === 'dbc') return { filename:`${name}.dbc`,contentType:'application/octet-stream',content:zip([{name:`${name}.${doc.language === 'python'?'python':doc.language}`,content:Buffer.from(JSON.stringify({version:'NotebookV1',name:doc.asset.name,language:doc.language,commands:doc.cells.map(cell=>({version:'CommandV1',command:cell.kind==='markdown'?`%md\n${cell.source}`:(cell.language??doc.language)!==doc.language?`%${cell.language}\n${cell.source}`:cell.source}))}))}]) };
  if (format === 'rmd') return { filename:`${name}.Rmd`,contentType:'text/plain; charset=utf-8',content:doc.cells.map(cell=>{if(cell.kind==='markdown')return cell.source;const fence='`'.repeat(Math.max(3,...[...cell.source.matchAll(/`+/g)].map(m=>m[0].length+1)));return `${fence}{${cell.language??doc.language}}\n${cell.source}\n${fence}`;}).join('\n\n')+'\n' };
  if (format === 'ipynb') return {
    filename: `${name}.ipynb`, contentType: 'application/x-ipynb+json',
    content: JSON.stringify({ nbformat: 4, nbformat_minor: 5,
      metadata: { kernelspec: { name: doc.language === 'python' ? 'python3' : 'sql', display_name: doc.language === 'python' ? 'Python 3' : 'SQL', language: doc.language }, language_info: { name: doc.language } },
      cells: doc.cells.map(cell => ({ id: cell.id, cell_type: cell.kind === 'markdown' ? 'markdown' : 'code',
        metadata: cell.kind === 'code' ? { language: (cell.language ?? doc.language) } : {},
        source: cell.kind === 'code' && (cell.language ?? doc.language) !== doc.language ? `%%${(cell.language ?? doc.language)}\n${cell.source}` : cell.source,
        ...(cell.kind === 'code' ? { execution_count: null, outputs: [] } : {}) })),
    }, null, 2) + '\n',
  };
  if (format === 'html') return {
    filename: `${name}.html`, contentType: 'text/html; charset=utf-8',
    content: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'"><meta name="datacube-notebook" content="${Buffer.from(JSON.stringify({language:doc.language,cells:doc.cells})).toString('base64')}"><title>${escape(doc.asset.name)}</title></head><body><h1>${escape(doc.asset.name)}</h1>${doc.cells.map(cell => `<section><h2>${escape(cell.kind === 'markdown' ? 'Markdown' : (cell.language ?? doc.language))}</h2><pre>${escape(cell.source)}</pre></section>`).join('\n')}</body></html>`,
  };
  const comment = doc.language === 'sql' ? '--' : doc.language === 'scala' ? '//' : '#';
  const cells = doc.cells.map(cell => cell.kind === 'code' && (cell.language ?? doc.language) === doc.language ? cell.source
    : [`${comment} MAGIC %${cell.kind === 'markdown' ? 'md' : (cell.language ?? doc.language)}`, ...cell.source.split('\n').map(line => `${comment} MAGIC ${line}`)].join('\n'));
  return { filename: `${name}.${doc.language === 'python' ? 'py' : doc.language}`, contentType: 'text/plain; charset=utf-8',
    content: `${comment} Datacube notebook source\n${cells.join(`\n\n${comment} COMMAND ----------\n\n`)}\n` };
}
