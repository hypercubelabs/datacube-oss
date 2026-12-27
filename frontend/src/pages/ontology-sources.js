import {SOURCES as t} from '../core/ontology-source-strings.js';
import {writebackState} from '../services/ontology-sources-api.js';
import {esc} from '../core/utils.js';
import {skeleton} from '../shell/skeletons.js';
import {realState} from '../services/dx-real.js';
import {tableHref} from '../services/source-links.js';
export function writebackPanel(x){
  const dataset=x.projection?.writeback,entry=writebackState.get(x.id),value=entry?.value;
  return `<section class="dx-box"><header><h3>${t.writeback}</h3>${dataset?`<button class="btn dx-sm" data-a="dxWritebackRefresh" ${entry?.status==='loading'?'disabled':''}>${t.checkStatus}</button>`:`<button class="btn dx-sm" data-a="dxWritebackCreate">${t.configure}</button>`}</header>
    ${dataset?`<p>${realState.datasets[dataset.id]?`<a href="${esc(tableHref(realState.datasets[dataset.id]))}"><code>${esc(realState.datasets[dataset.id])}</code></a>`:`<code>${esc(dataset.id)}</code>`}</p><p class="dx-mute">${t.checkHint}</p>${entry?.status==='loading'?skeleton(t.loading):entry?.status==='error'?`<p role="alert">${t.statusUnavailable}</p>`:value?`<p><strong>${esc(t.status[value.state]||t.statusUnavailable)}</strong></p><p>${esc(t.sequence(value.editSequence,value.publishedSequence))}</p>${value.snapshot?`<p>${t.publishedSnapshot}: <code>${esc(value.snapshot.snapshotId)}</code></p>`:''}${value.state==='failed'?`<p role="alert">${esc(t.failure[value.error]||t.publicationFailed)}</p>`:''}`:`<p class="dx-mute">${t.statusIdle}</p>`}`:`<p class="dx-mute">${t.notConfigured}</p>`}
  </section>`;
}
