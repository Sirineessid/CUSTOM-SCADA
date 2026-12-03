#!/usr/bin/env node
/**
 * custom-SCADA: copy the main project's object library (Resources > Images/Widgets)
 * into an existing site folder. New sites do this automatically in createSite();
 * this helper is for sites created before that change.
 *
 * Usage: node tools/sync-site-resources.js --site <name> [--repo <path>]
 *        node tools/sync-site-resources.js --all
 *        node tools/sync-site-resources.js --site test --dry-run
 */
const fs = require('fs');
const path = require('path');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a.startsWith('--')) args[a.slice(2)] = process.argv[++i] ?? true;
}
const repo = path.resolve(args.repo || path.join(__dirname, '..'));
const serverDir = path.join(repo, 'server');
const sitesRoot = path.join(serverDir, 'sites');
const all = args.all === true;
const site = args.site;
if (!all && !site) { console.error('Missing --site <name> (or use --all)'); process.exit(1); }
const sites = all
    ? fs.readdirSync(sitesRoot, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('_') && fs.existsSync(path.join(sitesRoot, e.name, 'site.json')))
        .map(e => e.name)
    : [site];
if (!sites.length) { console.error('No site found to synchronize'); process.exit(1); }

let grandTotal = 0;
for (const name of sites) {
    const siteDir = path.join(sitesRoot, name);
    console.log(`\nSite: ${name}`);
    let total = 0;
    for (const folder of ['_images', '_widgets']) {
        const source = path.join(serverDir, folder);
        const target = path.join(siteDir, folder);
        if (!fs.existsSync(source)) { console.log(`  ${folder}: no library in main project`); continue; }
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
        console.log(`  ${folder}: ${args['dry-run'] ? 'would copy' : 'copied'} from ${source}`);
    }
    grandTotal += total;
    console.log(`  file(s): ${total}`);
}
console.log(`\nGrand total: ${grandTotal}${args['dry-run'] ? ' (dry run)' : ''}`);
console.log(args['dry-run'] ? '' : 'Open the site editor and check Resources > Images (the "+" button on the Resources panel).');
