// Texts of the Workshop widgets added in DAT-128 (Metric, Timeline, Map, Form, Agent chat), of the Function widget (DAT-266, ONT-18) and of the links between widgets.
import {phrase} from './i18n.js';
export const WW = Object.freeze({
  kinds: Object.freeze({metric: phrase('Metric'), timeline: phrase('Timeline'), map: phrase('Map'), form: phrase('Form'), agent_chat: phrase('Agent chat'), function: phrase('Function')}),
  picker: Object.freeze({
    metric: phrase('One number: count, sum, average, minimum or maximum of a property'),
    timeline: phrase('Objects in order of a date or time property'),
    map: phrase('Objects that have a latitude and a longitude'),
    form: phrase('Fills in an action type and proposes it for approval'),
    agent_chat: phrase('A conversation with a Tess Agent'),
    function: phrase('Runs a published Function and shows what it returns'),
  }),
  ops: Object.freeze([['count', phrase('Count')], ['sum', phrase('Sum')], ['avg', phrase('Average')], ['min', phrase('Minimum')], ['max', phrase('Maximum')]]),
  directions: Object.freeze([['asc', phrase('Oldest first')], ['desc', phrase('Newest first')]]),
  fields: Object.freeze({
    title: phrase('Title'), type: 'Object type', op: phrase('Calculation'), property: phrase('Property'), dateProperty: phrase('Date or time property'), label: phrase('Label property'),
    direction: phrase('Order'), publish: phrase('Selecting an object here sets the selection'), action: 'Action type', selection: phrase('Selection'), agent: phrase('Tess Agent'), none: phrase('None'),
  }),
  follow: Object.freeze({
    button: phrase('Follow a selection'), title: phrase('Follow a selection'), note: phrase('Shows only the objects whose property equals a property of the object selected in another widget.'),
    selection: phrase('Selection'), property: phrase('This widget property'), source: phrase('Selected object property'), missing: phrase('Add a widget that selects objects first (an Object table, a Timeline or a Map).'),
    none: phrase('This widget cannot follow a selection.'), remove: phrase('Stop following'),
  }),
  panel: Object.freeze({function: phrase('Function'), inputs: phrase('Inputs'), edit: phrase('Edit settings'), publishes: phrase('Publishes'), follows: phrase('Follows'), filters: phrase('Filters from'), calc: phrase('Calculation'), date: phrase('Date property'), label: phrase('Label property'), order: phrase('Order'), lat: phrase('Latitude'), lon: phrase('Longitude'), agent: phrase('Agent'), fields: phrase('Fields')}),
  metric: Object.freeze({exact: phrase('Exact value over the objects you can see'), empty: phrase('No value')}),
  timeline: Object.freeze({empty: phrase('No objects to show.'), shown: (n, total) => phrase`${n} of ${total} objects`, noDate: phrase('No date')}),
  map: Object.freeze({empty: phrase('No objects with a position.'), partial: phrase('Only the first objects are shown.'), count: n => phrase`${n} on the map`, one: phrase('Only one map widget fits in an application.')}),
  form: Object.freeze({
    needSelection: phrase('Select an object first.'), legacy: phrase('This action type has no form here. Open it in Actions.'), loading: phrase('Loading the form…'), submit: phrase('Propose'), sending: phrase('Proposing…'),
    note: phrase('Nothing is written yet. A person approves the proposal in Actions, then it is applied.'), richField: phrase('Use the full form for this field.'), fullForm: phrase('Open the full form'),
    created: id => phrase`Proposal ${id} is waiting for approval`, open: phrase('Open in Actions'), saveFirst: phrase('Save the application draft first.'), changed: phrase('The action type changed. Update the Form widget before using it.'),
    noAction: phrase('No action type is published for you yet.'), required: phrase('Required'),
  }),
  chat: Object.freeze({
    placeholder: phrase('Ask the agent'), send: phrase('Send'), thinking: phrase('The agent is working…'), empty: phrase('Ask the agent a question about your data.'), unavailable: phrase('The agent is not available to you.'), slow: phrase('The agent is taking longer than expected and did not answer. Your question is back in the box: press Send to try again.'),
    noAgent: phrase('No Tess Agent is available to you yet. Create one in Agents.'), reset: phrase('New conversation'), you: phrase('You'), agent: phrase('Agent'), saveFirst: phrase('Save the application draft first.'),
  }),
  fn: Object.freeze({
    function: phrase('Function'), version: phrase('Version'), input: (name, type) => phrase`Input ${name} (${type})`, value: name => phrase`Value of ${name}`,
    ask: phrase('Ask in the widget'), fixed: phrase('Fixed value'), selection: name => phrase`Selected object in ${name}`, filter: name => phrase`Variable ${name}`,
    note: phrase('The Function runs with the permissions of the person who uses the module. Objects come from a selection; other inputs are asked in the widget, come from a variable or are fixed.'),
    none: phrase('No Function with a published version is available to you yet. Publish one in Functions.'), loading: phrase('Loading the Functions…'),
    edits: phrase('This Function returns ontology edits. Use it in an Action instead.'), needSelection: type => phrase`Add a widget that selects ${type} objects first (an Object table, a Timeline or a Map).`,
    needValue: name => phrase`Choose a value for ${name}.`, badValue: name => phrase`The value of ${name} does not match its type.`,
    run: phrase('Run'), running: phrase('Running…'), rerun: phrase('Run again'), empty: phrase('Run the Function to see the result.'), missing: names => phrase`Choose a value for ${names} first.`,
    pickObject: phrase('Select an object in a table.'), stale: phrase('The inputs changed after the last run. Run again to update the result.'), saveFirst: phrase('Save the application draft first.'),
    deprecated: phrase('This Function is deprecated. The widget keeps the version it uses.'), unavailable: phrase('This Function is not available to you here: it has no published version you can run, or it returns ontology edits.'), result: phrase('Result'), noValue: phrase('No value'), objects: n => phrase`${n} objects`, slow: phrase('The Function is still running. Refresh the module to see the result.'),
    failed: code => code === 'function_error' ? phrase('The Function stopped with an error.') : code === 'quota_exceeded' ? phrase('The Function used more time or memory than it is allowed.') : code === 'invalid_output' ? phrase('The Function returned a value of another type.') : phrase('The Function could not run. Try again in a moment.'),
    handoff: name => phrase`Choose the module where the Function ${name} goes. It opens in the editor with the Function widget ready to add.`, cancel: phrase('Cancel'),
  }),
  errors: Object.freeze({pickFunction: phrase('Choose a Function and a version.'), pickType: phrase('Choose an object type.'), pickProperty: phrase('Choose a property.'), needGeo: phrase('This object type has no numeric latitude and longitude properties.'), needDate: phrase('Choose a date or time property.'), pickAgent: phrase('Choose a Tess Agent.'), pickAction: phrase('Choose an action type.'), needNumber: phrase('Choose a numeric property for this calculation.')}),
});
