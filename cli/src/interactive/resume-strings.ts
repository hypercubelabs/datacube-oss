export const resumeStrings={
 summary:'List your recent Tess conversations and reopen one in a terminal',
 loading:'Loading your recent Tess conversations…',opening:'Checking conversation access…',
 title:'RECENT CONVERSATIONS',empty:'No available Tess conversations.',hint:'↑↓ choose · Enter reopen · Esc cancel',
 restored:(title:string,count:number)=>`Resumed ${title} · showing ${count} recent messages`,
 changed:'The session changed. Open the conversation again.',
};
