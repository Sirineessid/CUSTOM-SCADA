#!/usr/bin/env node
/**
 * custom-SCADA: copy the main project's object library (Resources > Images/Widgets)
 * into an existing site folder. New sites do this automatically in createSite();
 * this helper is for sites created before that change.
 *
 * Usage: node tools/sync-site-resources.js --site <name> [--repo <path>]
 *        node tools/sync-site-resources.js --site test --dry-run
 */
const fs = require('fs');
const path = require('path');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i] ?? true;
}
const site = args.site;
if (!site) { console.error('Missing --site <name>'); process.exit(1); }
const repo = path.resolve(args.repo || path.join(__dirname, '..'));
const serverDir = path.join(repo, 'server');
const siteDir = path.join(serverDir, 'sites', site);
if (!fs.existsSync(path.join(siteDir, 'site.json'))) {
    console.error(`Site '${site}' not found in ${path.join(serverDir, 'sites')}`);
    process.exit(1);
}

let total = 0;
for (const folder of ['_images', '_widgets']) {
    const source = path.join(serverDir, folder);
    const target = path.join(siteDir, folder);
    if (!fs.existsSync(source)) { console.log(`${folder}: no library in main project`); continue; }
    const walk = (dir, relative) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const rel = path.join(relative, e.name);
            const from = path.join(dir, e.name);
            const to = path.join(target, rel);
            if (e.isDirectory()) {
                if (!args['dry-run']) fs.mkdirSync(to, { recursive: true });
                walk(from, rel);
            } else if (e.isFile()) {
                total++;
                if (!args['dry-run']) {
                    fs.mkdirSync(path.dirname(to), { recursive: true });
                    fs.copyFileSync(from, to);
                }
            }
        }
    };
    if (!args['dry-run']) fs.mkdirSync(target, { recursive: true });
    walk(source, '');
    console.log(`${folder}: ${args['dry-run'] ? 'would copy' : 'copied'} from ${source}`);
}
console.log(`Total file(s): ${total}${args['dry-run'] ? ' (dry run)' : ''}`);
console.log(args['dry-run'] ? '' : `Open http://127.0.0.1:1885/site/${site}/editor and check Resources.`);
