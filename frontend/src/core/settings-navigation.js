import {phrase} from './i18n.js';
export const SETTINGS_NAV=[
 {label:phrase('Workspace admin'),admin:true,items:[['workspace-appearance',phrase('Appearance')],['workspace-identity-and-access',phrase('Identity and access')],['workspace-security',phrase('Security')],['workspace-compute',phrase('Compute')],['workspace-development',phrase('Development')],['workspace-notifications',phrase('Notifications')],['workspace-maps',phrase('Maps')],['workspace-markings','Markings'],['workspace-checkpoints','Checkpoints'],['workspace-tess',phrase('Tess')],['workspace-advanced',phrase('Advanced')]]},
 {label:phrase('User'),items:[['profile',phrase('Profile')],['preferences',phrase('Preferences')],['developer',phrase('Developer')],['linked-accounts',phrase('Linked accounts')],['notifications',phrase('Notifications')]]}
];
export const SETTINGS_SECTIONS=new Map(SETTINGS_NAV.flatMap(group=>group.items));
export const settingsHref=section=>'#/settings?section='+encodeURIComponent(section);
// Sections with a real backend. The others stay in the menu, visible and disabled.
export const ENABLED_SETTINGS=Object.freeze({profile:{admin:false},preferences:{admin:false},developer:{admin:false},'linked-accounts':{admin:false},notifications:{admin:false},'workspace-appearance':{admin:true},'workspace-development':{admin:true},'workspace-identity-and-access':{admin:true},'workspace-notifications':{admin:true},'workspace-advanced':{admin:true},'workspace-security':{admin:true},'workspace-compute':{admin:true},'workspace-maps':{admin:true},'workspace-markings':{admin:true},'workspace-checkpoints':{admin:true},'workspace-tess':{admin:true}});
export const settingsAllowed=(section,admin)=>!!ENABLED_SETTINGS[section]&&(!ENABLED_SETTINGS[section].admin||admin);
// The section a Settings address shows: the one asked for, else the first one this person can use.
export const currentSection=(wanted,admin)=>wanted&&SETTINGS_SECTIONS.has(wanted)?wanted:'profile';
