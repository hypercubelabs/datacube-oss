import {phrase} from './i18n.js';
export const LINKS=Object.freeze({
  create:phrase('Create link type'),edit:phrase('Edit link type'),save:phrase('Save'),createButton:phrase('Create'),from:phrase('From'),to:phrase('To'),method:phrase('Join method'),
  key:phrase('Foreign key'),hand:phrase('Linked by hand'),dataset:phrase('Join table dataset'),table:phrase('Join table'),chooseTable:phrase('Select a published table'),
  loading:phrase('Loading tables and columns'),retry:phrase('Refresh tables'),unavailable:phrase('Tables could not be loaded. Refresh and try again.'),
  noTables:phrase('No published table is available to your session.'),chooseColumn:phrase('Select a key column'),noColumns:phrase('No compatible key column is available.'),chooseTypes:phrase('Choose both object types.'),
  sourceKey:name=>phrase`Column for ${name}`,targetKey:name=>phrase`Column for ${name}`,keyOn:name=>phrase`Foreign key on ${name}`,
  properties:phrase('Link properties'),propertiesHint:phrase('Choose columns to show on each link. Keys are mapped separately.'),
  name:name=>phrase`Name seen from ${name}`,cardinality:phrase('Cardinality'),one:phrase('One'),many:phrase('Many'),noKey:phrase('No compatible source property'),
  differentKeys:phrase('Choose a different column for each end of the link.'),chooseKeys:phrase('Choose compatible columns for both object keys.'),
  mappingInvalid:phrase('Mapped columns are unavailable or incompatible. Restore access or the source schema, or create a new link type.'),unavailableColumn:name=>phrase`${name} (unavailable)`,
  immutable:phrase('The backing mapping is fixed. Create a new link type to use other columns or properties.'),
  chooseSource:phrase('Choose a published join table.'),wait:phrase('Wait for the table columns to load.'),
  note:phrase('Dataset links follow published data. Editing the source creates, updates or removes the links and their properties.'),
  cannotEdit:phrase('This type has derived properties; its links cannot be edited here.'),
  created:name=>phrase`Link type ${name} created`,saved:phrase('Link type saved'),byDataset:phrase('By dataset'),
});
