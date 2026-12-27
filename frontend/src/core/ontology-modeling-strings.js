import {phrase} from './i18n.js';
export const MODELING=Object.freeze({
  displayName:phrase('Display name'),pluralName:phrase('Plural display name'),apiName:phrase('API name'),
  apiHint:phrase('Used by code and integrations. This name stays fixed after creation.'),
  typeApiInvalid:phrase('Use letters, digits, _ or -; start with a letter; up to 32 characters.'),
  linkApiInvalid:phrase('Use letters, digits and underscores; start with a letter; up to 64 characters.'),
  linkApiTaken:phrase('This API name is already used by a property or link on this object type.'),
  nameRequired:phrase('Enter a display name and an API name.'),namesTooLong:phrase('Display names have up to 256 characters.'),
  titleHint:phrase('The chosen value labels each object. Its primary key remains the unique identifier.'),
  noTitle:phrase('Choose a scalar property for the object title.'),apiImmutable:phrase('API names stay fixed. Create a new link type to use a different name.'),
  sourceProperty:phrase('Foreign key property'),foreignKeyHint:phrase('This property supplies the target key. The link has its own API name.'),
});
