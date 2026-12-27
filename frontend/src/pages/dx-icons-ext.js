// DAT-11: extra 16x16 line icons for the Map and Vertex (registered in the shared icon table, so dxi() and the graph module can draw them).
import {dxPaths} from './dx-kit.js';

Object.assign(dxPaths,{
 cursor:'M3 2l9 4.5-4 1.3L6.5 12z',
 area:'M2.5 2.5h11v11h-11z M5 2.5v11M2.5 6h11',
 ruler:'M1.5 10.5l9-9 4 4-9 9zM5 7l1.5 1.5M7.5 4.5L9 6M3 9l1.5 1.5',
 polygon:'M3 12l1-8 6-2.5 3 6.5-5 4.5z',
 line:'M2.5 12.5l4-6 3 3 4-6',
 point:'M8 1.5a4.5 4.5 0 0 0-4.5 4.5c0 3.2 4.5 8.5 4.5 8.5S12.5 9.2 12.5 6A4.5 4.5 0 0 0 8 1.5zM8 4.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3',
 pause:'M5.5 3v10M10.5 3v10',
 layers:'M8 1.5l6.5 3.2L8 8 1.5 4.7zM1.5 8L8 11.2 14.5 8M1.5 11.3L8 14.5l6.5-3.2',
 route:'M3 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM13 6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM4.5 11.5h4a2.5 2.5 0 0 0 0-5h-1a2.5 2.5 0 0 1 0-5h4',
 target:'M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8 1.5V4M8 12v2.5M1.5 8H4M12 8h2.5',
 scenario:'M2 13V3M2 13h12M4.5 10l2.5-3 2 2 3.5-4.5M10.5 4.5H13V7',
 expand:'M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9',
 vertex:'M3 4.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zM13 8a1.8 1.8 0 1 0 0-3.6A1.8 1.8 0 0 0 13 8zM6 15a1.8 1.8 0 1 0 0-3.6A1.8 1.8 0 0 0 6 15zM4.5 3.3l6.8 2M4.2 5L5.5 11M11.8 8l-4.4 3.8',
 process:'M1.5 3h4v3h-4zM10.5 10h4v3h-4zM5.5 4.5H8V11.5h2.5M1.5 10h4v3h-4z',
 clockw:'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11M8 5v3.2l2.2 1.3'
});
