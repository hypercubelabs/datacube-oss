// Re-export the driver to code outside platform/ (dispatcher does not have node_modules itself; image only installs platform/).
import pg from 'pg';
export default pg;
