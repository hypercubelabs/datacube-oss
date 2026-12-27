// Create and edit an action type on the real API (POST /v1/action-definitions). The approved "New action type" and "Edit action type"
// controls open this form for legacy input/step definitions. Complete DAT-108 definitions use action-rules-author.js and its editor.
import {phrase} from '../core/i18n.js';
import {toast} from '../ui/toast.js';
import {realState} from '../services/dx-real.js';
import {actionsApi} from '../services/actions-api.js';
import {proposalError} from '../services/action-rules.js';
import {definitionBody, operationalProperties, targetColumnOf, ACTION_ID, PARAMETER_NAME, LIMITS} from '../services/actions-bodies.js';
import {openForm} from './dx-dialog.js';
import {reloadDefinitions} from './action-queue.js';

const describe = proposalError;
const propsOf = id => { const t = realState.types.find(x => x.id === id); return t ? operationalProperties(t.raw) : []; };
const range = (v, r, label) => { const n = Number(v); return Number.isInteger(n) && n >= r.min && n <= r.max ? null : phrase`${label} must be a whole number from ${r.min} to ${r.max}.`; };

function open(def) {
  const types = realState.types;
  if (!types.length) { toast(phrase('Create an object type first.'), true); return; }
  const first = def ? def.writable[0] : null;
  const typeId = first?.typeId || types.find(t => propsOf(t.id).length)?.id || types[0].id;
  const columns = def?.inputs ?? [], target = def ? targetColumnOf(columns) : null;
  const valueColumn = def ? columns.find(c => c !== target) : null;
  const extraColumns = def ? columns.filter(c => c !== target && c !== valueColumn).map(c => ({...c})) : [];
  const vals = {
    name: def?.id || '', type: typeId, property: first?.property || propsOf(typeId)[0]?.name || '', param: valueColumn?.name || propsOf(typeId)[0]?.name || '', paramTouched: !!def,
    required: valueColumn ? valueColumn.nullable === false : true, separation: def?.separationOfDuties ?? false, proposalTtl: def?.proposalTtlSeconds ?? LIMITS.proposalTtl.def, approvalTtl: def?.approvalTtlSeconds ?? LIMITS.approvalTtl.def, timeout: def?.timeoutSeconds ?? LIMITS.timeout.def,
  };
  const fields = v => {
    const props = propsOf(v.type);
    return [
      {key: 'name', label: phrase('Name'), req: true, ph: 'set_priority', ...(def ? {lock: phrase('The name is fixed after the action type is created')} : {}), hint: def ? '' : phrase('Letters, digits, - and _; starts with a letter.')},
      {key: 'type', label: phrase('Object type'), type: 'select', options: types.map(t => [t.id, t.displayName || t.id]), ...(def ? {lock: phrase('The object type is fixed for this action type')} : {})},
      {key: 'property', label: phrase('Property it sets'), type: 'select', options: props.length ? props.map(p => [p.name, `${p.name} (${p.type})`]) : [['', phrase('No operational property')]], hint: props.length ? phrase('Only operational properties can be written by an action.') : phrase('This type has no operational property. Add one in the Ontology Manager first.')},
      {key: 'param', label: phrase('Value parameter'), req: true, hint: phrase('The person proposing the action fills this in. It has the type of the property.')},
      {key: 'required', label: '', type: 'check', text: phrase('The value is required')},
      {type: 'heading', label: phrase('Approval and deadlines')},
      {key: 'separation', label: '', type: 'check', text: phrase('Separation of duties: the person who proposed cannot approve')},
      {key: 'proposalTtl', label: phrase('Proposal valid for (seconds)'), type: 'number', hint: phrase`${LIMITS.proposalTtl.min} to ${LIMITS.proposalTtl.max}`},
      {key: 'approvalTtl', label: phrase('Approval valid for (seconds)'), type: 'number', hint: phrase`${LIMITS.approvalTtl.min} to ${LIMITS.approvalTtl.max}`},
      {key: 'timeout', label: phrase('Invocation timeout (seconds)'), type: 'number', hint: phrase`${LIMITS.timeout.min} to ${LIMITS.timeout.max}`},
    ];
  };
  openForm({
    title: def ? phrase`Edit action type · ${def.id}` : phrase('New action type'), wide: true, vals, fields, label: def ? phrase('Save as new version') : phrase('Create action type'), busyLabel: phrase('Saving…'),
    note: def ? phrase`Saving publishes version ${Number(String(def.version).replace(/^v/, '')) + 1}; proposals already made keep the version they were made on.` : phrase('The action sets one operational property of one object. People propose it and a person approves it before anything changes.'),
    onChange(v, key) {
      if (key === 'type') { v.property = propsOf(v.type)[0]?.name || ''; if (!v.paramTouched) v.param = v.property; }
      if (key === 'property' && !v.paramTouched) v.param = v.property;
      if (key === 'param') v.paramTouched = true;
    },
    run(v) {
      const name = v.name.trim(), property = propsOf(v.type).find(p => p.name === v.property);
      if (!def && !ACTION_ID.test(name)) return phrase('The name must start with a letter and use only letters, digits, - and _ (up to 64).');
      if (!property) return phrase('Choose an operational property.');
      const param = v.param.trim() || property.name;
      if (!PARAMETER_NAME.test(param)) return phrase('The value parameter must start with a letter and use only letters, digits and _.');
      const targetName = target?.name || 'target';
      if (param === targetName) return phrase`The value parameter cannot be called "${targetName}": that name is the object.`;
      const bad = range(v.proposalTtl, LIMITS.proposalTtl, phrase('The proposal deadline')) || range(v.approvalTtl, LIMITS.approvalTtl, phrase('The approval deadline')) || range(v.timeout, LIMITS.timeout, phrase('The timeout'));
      if (bad) return bad;
      const body = definitionBody({actionId: def?.id || name, typeId: v.type, property, targetParameter: targetName, valueParameter: param, required: v.required, separationOfDuties: v.separation,
        proposalTtlSeconds: Number(v.proposalTtl), approvalTtlSeconds: Number(v.approvalTtl), timeoutSeconds: Number(v.timeout), extraColumns});
      return (async () => {
        try {
          const saved = def ? await actionsApi.update(body, def.version) : await actionsApi.create(body);
          await reloadDefinitions();
          toast(def ? phrase`${saved.id} saved as v${String(saved.version).replace(/^v/, '')}` : phrase`Action type ${saved.id} created`);
          if (!def) location.hash = '#/actions?a=' + encodeURIComponent(saved.id);
        } catch (error) {
          if (error.code === 'revision_conflict') {
            await reloadDefinitions().catch(() => {});
            return def ? phrase('This action type changed since you opened it. It was reloaded; open Edit again.') : phrase('An action type with this name already exists.');
          }
          return error.status === 422 && error.serverMessage ? error.serverMessage : describe(error);
        }
        return undefined;
      })();
    },
  });
}
export const AUA = {
  dxActNew() { open(null); },
  dxActEdit(el) { const def = realState.definitions.find(d => d.id === el.dataset.id); if (def?.rules) location.hash = '#/actions?a=' + encodeURIComponent(def.id); else if (def) open(def); },
};
