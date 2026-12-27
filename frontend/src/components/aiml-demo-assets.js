import '../styles/pages/aiml-assets.css';
// Assets of the replica enter the src bundle, also in the installation that limits public/.
const labels={atlassian:'Atlassian',github:'GitHub',gmail:'Gmail',google_calendar:'Google Calendar',google_drive:'Google Drive',microsoft_365:'Microsoft 365',slack:'Slack'};
export const bundleDemoAssets=html=>html.replace(/<img src="\/assets\/agents\/mcp-([a-z0-9_]+)\.(?:svg|png)" alt="">/g,(tag,key)=>labels[key]?`<span class="aiml-mcp-logo aiml-logo-${key}" role="img" aria-label="${labels[key]}"></span>`:tag);
