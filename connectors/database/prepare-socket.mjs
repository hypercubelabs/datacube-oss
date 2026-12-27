// Executed explicitly by the administrator in the same context as Docker of the installation.
// Creates only the dedicated volume; not instala/reinicia services or reads secrets.
import { execFileSync } from 'node:child_process';
const project = process.argv[2];
if (!project || !/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new Error('please inform the approved project name');
const volume = `${project}_database_egress`;
execFileSync('docker', ['volume', 'create', volume], { stdio: ['ignore', 'ignore', 'inherit'] });
const mount = execFileSync('docker', ['volume', 'inspect', volume, '--format', '{{.Mountpoint}}'], { encoding: 'utf8' }).trim();
if (!mount.startsWith('/') || /[\r\n:]/.test(mount)) throw new Error('Linux daemon with absolute Mountpoint required');
console.log(`DATACUBE_DATABASE_EGRESS_SOCKET_HOST=${mount}/database-egress.sock`);
