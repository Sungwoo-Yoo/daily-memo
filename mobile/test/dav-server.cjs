// CI 용 WebDAV 서버 (에뮬레이터에서는 10.0.2.2:18080)
const { v2: webdav } = require('webdav-server');
const um = new webdav.SimpleUserManager();
const u = um.addUser('me', 'pw-secret', false);
const pm = new webdav.SimplePathPrivilegeManager();
pm.setRights(u, '/', ['all']);
const server = new webdav.WebDAVServer({ port: 18080, hostname: '0.0.0.0', httpAuthentication: new webdav.HTTPBasicAuthentication(um, 'r'), privilegeManager: pm });
server.start(() => console.log('WebDAV :18080'));
