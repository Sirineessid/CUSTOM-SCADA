/**
 * custom-SCADA: HTML files of a site (runs in the FUXA instance of the site)
 *
 * After each save of the project, the folder of the site gets one HTML file per page, organised like the menu:
 *   pages/<page>/index.html (page of the first level), pages/<page>/<sub-page>.html (its sub-pages)
 * with the synoptic and its objects, configuration.html (page Configuration + all the properties configured in the editor),
 * configuration/site.json, pages.json, tags.json, navigation.json (tree of the pages, library of the tags, menu), assets/.
 * The old addresses (accueil.html, alarmes.html...) stay valid: small files that open the new address.
 * A file is written only when its content changed (the other pages are not written again).
 * The list of the written files is kept in pages.json, to remove the files of the deleted pages.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const MANIFEST = 'pages.json';
const CONFIGURATION_VIEW = 'v_site_configuration';
const CURVES_VIEW = 'v_site_courbes';
const HISTORY_VIEW = 'v_site_historique';
const ALARMS_VIEW = 'v_site_alarmes';
/** wait the end of the saves of the editor (one save per view, layout...) before writing */
const WRITE_DELAY = 1500;

var runtime;
var logger;
var siteName;
var siteDir;
var siteSettings;
var timer = null;
var upgradeChecked = false;
/** files of the pages, for the navigation bar of the files (set before each writing) */
var navFiles = [];
/** custom-SCADA: groups of sub-pages for the generated navigation bar (dropdown under their parent) */
var navGroups = [];

function init(_runtime, settings, _logger, _siteName) {
    runtime = _runtime;
    logger = _logger;
    siteName = _siteName;
    siteDir = path.dirname(settings.workDir);
    siteSettings = settings;
    require('./versions').init(runtime, settings, logger);
    // diagnostic: state of the connections, errors of communication (diagnostic.js)
    require('./diagnostic').init(runtime, settings, logger);
    // integrated simulator (simulator.js): restarted if it was running
    require('./simulator').init(runtime, settings, logger);
    // alarms by scenario and alarms of communication (scenarios.js)
    require('./scenarios').init(runtime, settings, logger);
    require('./commands').init(runtime, settings, logger, require('./audit'));
    // the project is saved by setProject (import, new site) or setProjectData (editor)
    ['setProject', 'setProjectData'].forEach(fnc => {
        const original = runtime.project[fnc];
        runtime.project[fnc] = function () {
            return original.apply(this, arguments).then(result => {
                schedule();
                return result;
            });
        };
    });
    schedule();
}

/**
 * the page Configuration of the first sites gets the frame showing configuration.html (template.js)
 * checked once, at the first writing of the files (the pages of the project are not loaded at the start)
 */
async function upgradeConfigurationPage(project) {
    const view = ((project.hmi && project.hmi.views) || []).find(v => v.id === CONFIGURATION_VIEW);
    const upgraded = require('./template').upgradeConfigurationView(view, siteName);
    if (upgraded) {
        await runtime.project.setProjectData('set-view', upgraded);
        await runtime.update('set-view', upgraded);
        logger.info('site files: page Configuration updated (configuration.html shown in the page)');
    }
    // page Alarmes (alarmes.html) for the sites made before it
    const added = require('./template').addAlarmsPage(project, siteName);
    if (added) {
        await runtime.project.setProjectData('set-view', added.view);
        await runtime.update('set-view', added.view);
        await runtime.project.setProjectData('layout', added.layout);
        await runtime.update('layout', added.layout);
        logger.info('site files: page Alarmes added (alarmes.html shown in the page, menu)');
    }
}

/** page of FUXA showing a file of the folder of the site in a frame (Configuration, Alarmes) */
function showsFile(view, file) {
    return Object.values(view.items || {}).some(item => item.type === 'svg-ext-own_ctrl-iframe' &&
        String((item.property && item.property.address) || '').endsWith(file));
}

/** the page Configuration that shows configuration.html is not copied in configuration.html */
function showsThisFile(view) {
    return Object.values(view.items || {}).some(item => item.type === 'svg-ext-own_ctrl-iframe' &&
        /configuration\.html$/.test((item.property && item.property.address) || ''));
}

function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => writeFiles().catch(err => logger.error(`site files: ${err}`)), WRITE_DELAY);
}

async function writeFiles() {
    const project = await runtime.project.getProject(null, -1);
    if (!project || !project.hmi) {
        return;
    }
    if (!upgradeChecked && (project.hmi.views || []).length) {
        upgradeChecked = true;
        // the save of the page writes the files again (setProjectData)
        await upgradeConfigurationPage(project);
    }
    const views = project.hmi.views || [];
    const files = [];
    const used = new Set(['configuration.html']);
    const pageViews = views.filter(view => view.id !== CONFIGURATION_VIEW);
    const paths = pagePaths(project, pageViews);
    pageViews.forEach(view => {
        files.push({ file: paths[view.id], page: view.name, viewId: view.id, legacy: fileName(view.name, used) });
    });
    const configurationView = views.find(view => view.id === CONFIGURATION_VIEW);
    const pageFiles = files.slice();
    files.splice(order(files), 0, { file: 'configuration.html', page: configurationView ? configurationView.name : 'Configuration', viewId: configurationView ? configurationView.id : null });
    // same order as the menu of the site (pages out of the menu after)
    const menu = ((project.hmi.layout && project.hmi.layout.navigation && project.hmi.layout.navigation.items) || []).map(item => item.view);
    const rankInMenu = f => { const i = menu.indexOf(f.viewId); return i < 0 ? menu.length : i; };
    navFiles = files.slice().sort((a, b) => rankInMenu(a) - rankInMenu(b));
    // custom-SCADA: group the generated links exactly like the menu tree (sub-pages under their parent)
    navGroups = [];
    const menuItems = ((project.hmi.layout && project.hmi.layout.navigation && project.hmi.layout.navigation.items) || []);
    menuItems.forEach(item => {
        if (!item.view || !(item.children || []).length) {
            return;
        }
        const parent = navFiles.find(f => f.viewId === item.view);
        const children = item.children.map(child => {
            const found = navFiles.find(f => f.viewId === child.view);
            return found ? { ...found, bkcolor: child.bkcolor } : null;
        }).filter(Boolean);
        if (parent && children.length) {
            navGroups.push({ item, parent, children });
        }
    });
    const written = {};
    pageViews.forEach((view, i) => {
        written[pageFiles[i].file] = pageHtml(view, project, pageFiles[i]);
        writeIfChanged(pageFiles[i].file, written[pageFiles[i].file]);
        // old address of the page (frames of the pages, links): opens the new one
        writeIfChanged(pageFiles[i].legacy, redirectHtml(pageFiles[i].file));
    });
    pageFiles.forEach(f => files.push({ file: f.legacy, page: `${f.page} (ancienne adresse)`, viewId: null }));
    files.forEach(f => { delete f.legacy; });
    written['configuration.html'] = configurationHtml(project, configurationView, pageFiles);
    writeIfChanged('configuration.html', written['configuration.html']);
    writeConfigurationFiles(project, pageViews, paths);
    // access to the data of the site (API) for the pages of the folder
    fs.copyFileSync(path.join(__dirname, 'site-api.client.js'), path.join(siteDir, 'site-api.js'));
    // scripts of the page Courbes and of the configuration of its graphs
    fs.copyFileSync(path.join(__dirname, 'courbes.client.js'), path.join(siteDir, 'courbes.js'));
    fs.copyFileSync(path.join(__dirname, 'graphs-editor.client.js'), path.join(siteDir, 'configuration-graphes.js'));
    fs.writeFileSync(path.join(siteDir, 'api.html'), apiHtml());
    // versions and backups of the site
    fs.copyFileSync(path.join(__dirname, 'versions.client.js'), path.join(siteDir, 'versions.js'));
    fs.copyFileSync(path.join(__dirname, 'alarms.client.js'), path.join(siteDir, 'alarmes.js'));
    files.push({ file: 'alarmes.js', page: 'Alarmes (script)', viewId: null });
    fs.writeFileSync(path.join(siteDir, 'versions.html'), versionsHtml());
    // diagnostic of the communication of the site
    fs.copyFileSync(path.join(__dirname, 'diagnostic.client.js'), path.join(siteDir, 'diagnostic.js'));
    // integrated simulator of equipments
    fs.copyFileSync(path.join(__dirname, 'simulator.client.js'), path.join(siteDir, 'simulateur.js'));
    fs.writeFileSync(path.join(siteDir, 'simulateur.html'), simulatorHtml());
    files.push({ file: 'simulateur.html', page: 'Simulateur', viewId: null }, { file: 'simulateur.js', page: 'Simulateur (script)', viewId: null });
    // remote commands (commands.js, commandes.js)
    fs.copyFileSync(path.join(__dirname, 'commands.client.js'), path.join(siteDir, 'commandes.js'));
    fs.writeFileSync(path.join(siteDir, 'commandes.html'), commandsHtml());
    files.push({ file: 'commandes.html', page: 'Commandes', viewId: null }, { file: 'commandes.js', page: 'Commandes (script)', viewId: null });
    fs.writeFileSync(path.join(siteDir, 'diagnostic.html'), diagnosticHtml());
    files.push({ file: 'diagnostic.html', page: 'Diagnostic', viewId: null }, { file: 'diagnostic.js', page: 'Diagnostic (script)', viewId: null });
    // light CMMS: equipment records, documents, work orders, preventive maintenance and spares
    fs.copyFileSync(path.join(__dirname, 'maintenance.client.js'), path.join(siteDir, 'maintenance.js'));
    fs.writeFileSync(path.join(siteDir, 'maintenance.html'), maintenanceHtml());
    files.push({ file: 'maintenance.html', page: 'Maintenance', viewId: null }, { file: 'maintenance.js', page: 'Maintenance (script)', viewId: null });
    files.push({ file: 'versions.html', page: 'Versions', viewId: null }, { file: 'versions.js', page: 'Versions (script)', viewId: null });
    files.push({ file: 'api.html', page: 'API', viewId: null }, { file: 'site-api.js', page: 'API (script)', viewId: null },
        { file: 'courbes.js', page: 'Courbes (script)', viewId: null }, { file: 'configuration-graphes.js', page: 'Configuration des graphiques (script)', viewId: null });

    // remove the files of the pages deleted or renamed since the last save
    const previous = readManifest();
    previous.filter(old => !files.some(f => f.file === old.file) && SITE_FILE.test(old.file)).forEach(old => {
        const file = path.join(siteDir, old.file);
        if (fs.existsSync(file)) {
            fs.unlinkSync(file);
        }
        // folder of a deleted page
        const folder = path.dirname(file);
        if (folder !== siteDir && fs.existsSync(folder) && !fs.readdirSync(folder).length) {
            fs.rmdirSync(folder);
        }
    });
    fs.writeFileSync(path.join(siteDir, MANIFEST), JSON.stringify({ site: siteName, updated: new Date().toISOString(), files }, null, 2));
    logger.info(`site files: ${files.length} HTML files written in ${siteDir}`);
    // version of the site (project, configurations, HTML files of the pages)
    await require('./versions').snapshot({ files: written }).catch(err => logger.error(`site versions: ${err}`));
}

/** position of configuration.html: after accueil and courbes, like in the menu */
function order(files) {
    const index = files.findIndex(f => f.file !== 'accueil.html' && f.file !== 'courbes.html');
    return index < 0 ? files.length : index;
}

/** files of the folder written by this module: page, pages/<page>/<file>, old addresses */
const SITE_FILE = /^(pages\/[a-z0-9-]+\/)?[a-z0-9-]+\.(html|js)$/;

/**
 * address of each page in the folder, like the tree of the menu (panel Sites):
 * pages/<page>/index.html for a page of the first level (and the pages out of the menu), pages/<page>/<sub-page>.html for its sub-pages
 */
function pagePaths(project, pageViews) {
    const items = (project.hmi.layout && project.hmi.layout.navigation && project.hmi.layout.navigation.items) || [];
    const parentOf = {};
    items.forEach(item => (item.children || []).forEach(child => {
        if (item.view && child.view) {
            parentOf[child.view] = item.view;
        }
    }));
    const byId = {};
    pageViews.forEach(view => { byId[view.id] = view; });
    const folders = {};
    const usedFolders = new Set();
    const paths = {};
    pageViews.filter(view => !byId[parentOf[view.id]]).forEach(view => {
        folders[view.id] = fileName(view.name, usedFolders).replace(/\.html$/, '');
        paths[view.id] = `pages/${folders[view.id]}/index.html`;
    });
    const usedInFolder = {};
    pageViews.filter(view => byId[parentOf[view.id]]).forEach(view => {
        const folder = folders[parentOf[view.id]];
        const used = usedInFolder[folder] = usedInFolder[folder] || new Set(['index.html']);
        paths[view.id] = `pages/${folder}/${fileName(view.name, used)}`;
    });
    return paths;
}

/** writes the file only when its content changed (the date of the writing does not count) */
function writeIfChanged(relative, content) {
    const file = path.join(siteDir, relative);
    const withoutDate = text => text.replace(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}(:\d{2})?/g, '');
    try {
        if (withoutDate(fs.readFileSync(file, 'utf8')) === withoutDate(content)) {
            return false;
        }
    } catch (err) {
        // new file
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return true;
}

/** old address of a page: opens its new address (pages/...) */
function redirectHtml(target) {
    const url = `/site/${encodeURIComponent(siteName)}/fichiers/${target}`;
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${esc(url)}"><title>${esc(target)}</title></head>
<body><p>Page déplacée : <a href="${esc(url)}">${esc(url)}</a></p><script>location.replace(${JSON.stringify(url)} + location.search + location.hash);</script></body></html>`;
}

/**
 * configuration/ of the site: site.json (site, home page), pages.json (tree of the pages and their files),
 * tags.json (library of the tags of the site: one definition per tag, used by all the pages), navigation.json (menu);
 * assets/ (images, icons, css, js of the site)
 */
function writeConfigurationFiles(project, pageViews, paths) {
    const layout = project.hmi.layout || {};
    const navigation = layout.navigation || { items: [] };
    const names = {};
    pageViews.forEach(view => { names[view.id] = view.name; });
    const pageEntry = (viewId, parent) => names[viewId] ? { id: viewId, name: names[viewId], file: paths[viewId], parent: parent || null, home: viewId === layout.start } : null;
    const tree = [];
    const listed = new Set();
    (navigation.items || []).forEach(item => {
        const entry = pageEntry(item.view);
        if (entry) {
            listed.add(item.view);
            entry.inMenu = true;
            tree.push(entry);
        }
        const children = (item.children || []).map(child => pageEntry(child.view, entry ? item.view : null)).filter(Boolean);
        children.forEach(child => { listed.add(child.id); child.inMenu = true; });
        if (entry) {
            entry.children = children;
        } else {
            tree.push(...children);
        }
    });
    pageViews.filter(view => !listed.has(view.id)).forEach(view => tree.push(Object.assign(pageEntry(view.id), { inMenu: false, children: [] })));
    const tags = [];
    Object.values(project.devices || {}).forEach(device => Object.values(device.tags || {}).forEach(tag => {
        if (!tag.sysType) {
            tags.push({ id: tag.id, name: tag.name, device: device.name, deviceId: device.id, address: tag.address || null, type: tag.type || null, description: tag.description || '' });
        }
    }));
    const json = value => JSON.stringify(value, null, 2);
    writeIfChanged('configuration/site.json', json({ site: siteName, home: layout.start ? pageEntry(layout.start) : null, pages: pageViews.length, tags: tags.length }));
    writeIfChanged('configuration/pages.json', json(tree));
    writeIfChanged('configuration/tags.json', json(tags));
    writeIfChanged('configuration/navigation.json', json(navigation));
    ['images', 'icons', 'css', 'js'].forEach(folder => fs.mkdirSync(path.join(siteDir, 'assets', folder), { recursive: true }));
}

function readManifest() {
    try {
        return JSON.parse(fs.readFileSync(path.join(siteDir, MANIFEST), 'utf8')).files || [];
    } catch (err) {
        return [];
    }
}

/** accueil.html from "Accueil": lower case, no accent, - instead of the other characters */
function fileName(pageName, used) {
    const base = String(pageName || 'page').normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
    let name = `${base}.html`;
    for (let i = 2; used.has(name); i++) {
        name = `${base}-${i}.html`;
    }
    used.add(name);
    return name;
}

/** page with the synoptic (SVG of the editor) and the definition of its objects; page = { file, legacy } */
/** frames of a combined view: page shown (link to its file), position, size, zoom */
function cardsTable(view) {
    let cards = [];
    try {
        cards = JSON.parse(view.svgcontent || '[]');
    } catch (err) {
        // content not readable
    }
    if (!cards.length) {
        return '<p class="empty">Aucun cadre.</p>';
    }
    // built here: the cells contain links (table() escapes its cells)
    const rows = cards.map((c, i) => {
        const card = c.card || {};
        const target = card.type === 'view' ? navFiles.find(f => f.page === card.data) : null;
        const content = card.type === 'view'
            ? (target ? `<a href="${esc(target.file)}">${esc(card.data)}</a>` : esc(card.data || '(aucune page)'))
            : `${esc(card.type || '')} ${esc(card.data || '')}`;
        return `<tr><td>${i + 1}</td><td>${content}</td><td>${esc(c.x)}, ${esc(c.y)}</td><td>${esc(c.cols)} × ${esc(c.rows)}</td><td>${esc(card.zoom || 1)}</td></tr>`;
    });
    return `<table><thead><tr><th>Cadre</th><th>Page</th><th>Position (colonne, ligne)</th><th>Taille (colonnes × lignes)</th><th>Zoom</th></tr></thead><tbody>
${rows.join('')}
</tbody></table>`;
}

function pageHtml(view, project, page) {
    const file = page.file;
    const profile = view.profile || {};
    const tags = tagNames(project);
    const items = Object.values(view.items || {});
    const liveUrl = `/site/${encodeURIComponent(siteName)}/home/${encodeURIComponent(view.name)}`;
    const live = view.id === CURVES_VIEW ? curvesLive() : view.id === HISTORY_VIEW ? historyLive() : view.id === ALARMS_VIEW ? alarmsLive() : '';
    // the page that shows this file in a frame: only the live part
    const own = showsFile(view, page.legacy) || showsFile(view, file);
    // page "cards" (combined view): its content is the list of the pages shown in its frames, not a drawing
    if (view.type === 'cards') {
        return document(`${view.name} - ${siteName}`, `${navBar(file)}
<header>
  <h1>${esc(view.name)} <small>${esc(siteName)}</small></h1>
  <p class="info">Vue combinée : plusieurs pages affichées ensemble dans des cadres. Affichage en direct : <a href="${liveUrl}">${esc(liveUrl)}</a></p>
</header>
<section>
  <h2>Pages affichées</h2>
  ${cardsTable(view)}
</section>
${jsonBlock('fuxa-view', view)}`);
    }
    return document(`${view.name} - ${siteName}`, `${navBar(file)}
<header>
  <h1>${esc(view.name)} <small>${esc(siteName)}</small></h1>
  <p class="info">Fichier généré automatiquement à chaque enregistrement de l'éditeur FUXA (${esc(dateText())}).
     Version en direct : <a href="${liveUrl}">${esc(liveUrl)}</a></p>
</header>
${live}
${own ? '' : `${live ? '<h2>Synoptique de la page (copie de l\'éditeur)</h2>' : ''}
<section class="synoptic" style="background:${esc(profile.bkcolor || '#ffffff')};width:${Number(profile.width) || 1280}px;height:${Number(profile.height) || 720}px">
${view.svgcontent || ''}
</section>
<section>
  <h2>Objets de la page (${items.length})</h2>
  ${itemsTable(items, tags)}
</section>`}
${jsonBlock('fuxa-view', view)}`);
}

/** configuration of the site: page Configuration + connections, tags, pages, objects, menu, alarms, scripts */
function configurationHtml(project, configurationView, files) {
    const tags = tagNames(project);
    const devices = Object.values(project.devices || {});
    const views = (project.hmi && project.hmi.views) || [];
    const menu = (project.hmi.layout && project.hmi.layout.navigation && project.hmi.layout.navigation.items) || [];
    const profile = (configurationView && configurationView.profile) || {};
    return document(`Configuration - ${siteName}`, `${navBar('configuration.html')}
<header>
  <h1>Configuration <small>${esc(siteName)}</small></h1>
  <p class="info">Fichier généré automatiquement à chaque enregistrement de l'éditeur FUXA (${esc(dateText())}).
     Il contient toutes les propriétés configurées dans l'éditeur pour ce site.</p>
</header>
${configurationView && !showsThisFile(configurationView) ? `<section class="synoptic" style="background:${esc(profile.bkcolor || '#ffffff')};width:${Number(profile.width) || 1280}px;height:${Number(profile.height) || 720}px">
${configurationView.svgcontent || ''}
</section>` : ''}
<section>
  <h2>Site</h2>
  ${table(['Propriété', 'Valeur'], [
        ['Nom du site', siteName],
        ['Adresse', `/site/${siteName}/`],
        ['Version FUXA', project.version || ''],
        ['Page de démarrage', viewName(views, project.hmi.layout && project.hmi.layout.start)],
        ['Fichiers HTML', files.map(f => f.file).concat('configuration.html').join(', ')]
    ])}
</section>
${historySection()}
${curvesSection(project)}
<section>
  <h2>Connexions (${devices.length})</h2>
  ${table(['Nom', 'Type', 'Activée', 'Polling (ms)', 'Paramètres'], devices.map(device => [
        device.name, device.type, device.enabled === false ? 'non' : 'oui', device.polling || '', flatten(device.property)
    ]))}
</section>
<section>
  <h2>Tags</h2>
  ${devices.map(device => {
        const deviceTags = Object.values(device.tags || {});
        return `<h3>${esc(device.name)} (${deviceTags.length})</h3>` + table(
            ['Nom', 'Adresse', 'Type', 'Description', 'Enregistrement (DAQ)', 'Mise à l\'échelle', 'Format', 'Zone morte'],
            deviceTags.map(tag => [
                tag.name, tag.address || tag.memaddress || '', tag.type || '', tag.description || '',
                tag.daq && tag.daq.enabled ? `oui, ${tag.daq.interval || ''} s${tag.daq.changed ? ', au changement' : ''}` : 'non',
                tag.scale && tag.scale.mode ? flatten(tag.scale) : '',
                tag.format !== undefined && tag.format !== null ? tag.format : '',
                tag.deadband && tag.deadband.value ? tag.deadband.value : ''
            ]));
    }).join('\n')}
</section>
<section>
  <h2>Pages (${views.length})</h2>
  ${table(['Page', 'Fichier', 'Taille', 'Fond', 'Objets'], views.map(view => {
        const file = files.find(f => f.viewId === view.id);
        const profile = view.profile || {};
        return [view.name, view.id === CONFIGURATION_VIEW ? 'configuration.html' : (file ? file.file : ''),
            `${profile.width || ''} x ${profile.height || ''}`, profile.bkcolor || '', Object.keys(view.items || {}).length];
    }))}
  ${views.map(view => `<h3>Objets de la page ${esc(view.name)}</h3>` + itemsTable(Object.values(view.items || {}), tags)).join('\n')}
</section>
<section>
  <h2>Menu</h2>
  ${table(['Texte', 'Page', 'Icône', 'Lien'], menu.map(item => [item.text, viewName(views, item.view), item.icon || '', item.link || '']))}
</section>
${listSection('Alarmes', project.alarms, alarm => [alarm.name, tags[alarm.property && alarm.property.variableId] || '', flatten({ high: alarm.highhigh || alarm.high, low: alarm.low })], ['Nom', 'Tag', 'Seuils'])}
${listSection('Scripts', project.scripts, script => [script.name, script.mode || '', (script.parameters || []).map(p => p.name).join(', ')], ['Nom', 'Mode', 'Paramètres'])}
${listSection('Graphiques (courbes)', project.charts, chart => [chart.name, (chart.lines || []).map(line => tags[line.id] || line.name || line.id).join(', ')], ['Nom', 'Tags'])}
${jsonBlock('fuxa-configuration', { site: siteName, devices: project.devices, hmi: project.hmi, alarms: project.alarms, scripts: project.scripts, charts: project.charts })}`);
}

/** source of the history (FUXA or PostgreSQL), without the password (history.js, _appdata/history-db.json) */
function historySection() {
    let config = { source: 'fuxa' };
    try {
        config = JSON.parse(fs.readFileSync(path.join(siteDir, '_appdata', 'history-db.json'), 'utf8'));
    } catch (err) {
        // no configuration: history of FUXA
    }
    const match = { name: 'nom du tag', address: 'adresse du tag', id: 'identifiant FUXA du tag' };
    const rows = config.source === 'postgres' ? [
        ['Source', 'PostgreSQL (lecture seule)'],
        ['Serveur', `${config.host}:${config.port}${config.ssl ? ' (SSL)' : ''}`],
        ['Base / utilisateur', `${config.database} / ${config.user}`],
        ['Table', config.table],
        ['Colonnes', `tag : ${config.tagColumn}, date/heure : ${config.timeColumn}, valeur : ${config.valueColumn}`],
        ['Correspondance', `la colonne ${config.tagColumn} contient le ${match[config.tagMatch] || match.name}`],
        ['Fuseau des dates', config.timeZone === 'UTC' ? 'UTC' : 'heure locale du serveur FUXA'],
        ['Filtre site', config.siteColumn ? `${config.siteColumn} = ${config.siteValue}` : 'aucun']
    ] : [['Source', 'FUXA (enregistrement intégré, SQLite)']];
    return `<section>
  <h2>Source de l'historique</h2>
  <p class="info">Données des pages Courbes et Historiques et de l'API. À modifier dans l'éditeur : panneau Sites, menu du site, Base de données (historique).</p>
  ${table(['Propriété', 'Valeur'], rows)}
</section>`;
}

/** choice of the period: dates + quick buttons, calls window.loadData(from, to) */
function periodControls() {
    return `<div class="period">
  <label>Du <input type="datetime-local" id="from"></label>
  <label>Au <input type="datetime-local" id="to"></label>
  <button data-hours="1">1 h</button><button data-hours="8">8 h</button><button data-hours="24">24 h</button><button data-hours="168">7 j</button>
  <button id="show" class="primary">Afficher</button>
  <span id="status" class="status"></span>
</div>
<script>
  (function () {
    var from = document.getElementById('from'), to = document.getElementById('to');
    function setLast(hours) {
      var now = Date.now();
      from.value = SiteApi.inputValue(now - hours * 3600000);
      to.value = SiteApi.inputValue(now);
      window.loadData(new Date(from.value), new Date(to.value));
    }
    document.querySelectorAll('.period [data-hours]').forEach(function (b) {
      b.addEventListener('click', function () { setLast(Number(b.getAttribute('data-hours'))); });
    });
    document.getElementById('show').addEventListener('click', function () {
      window.loadData(new Date(from.value), new Date(to.value));
    });
    window.addEventListener('load', function () { setLast(8); });
  })();
  function setStatus(text, error) {
    var s = document.getElementById('status');
    s.textContent = text;
    s.className = 'status' + (error ? ' error' : '');
  }
</script>`;
}

/** courbes.html: graphs configured in configuration.html (graphs.js), drawn by courbes.js with the API of the site */
function curvesLive() {
    return `<section>
  <h2>Courbes (données de l'API du site)</h2>
  <div id="graphs-app" data-site="${esc(siteName)}"></div>
</section>
<script src="site-api.js"></script>
<script src="courbes.js"></script>`;
}

/** alarmes.html: alarms of the site (active, history, thresholds), made by alarmes.js with the API of the site */
function alarmsLive() {
    return `<section>
  <div id="alarms-app" data-site="${esc(siteName)}"></div>
</section>
<script src="site-api.js"></script>
<script src="alarmes.js"></script>`;
}

/** historiques.html: table of the history of the tags of the page Courbes, from the API */
function historyLive() {
    return `<section>
  <h2>Historique (données de l'API du site)</h2>
  ${periodControls()}
  <p><button id="csv">Exporter en CSV</button></p>
  <div id="table" class="history"></div>
</section>
<script src="site-api.js"></script>
<script>
  var last = null;
  function escapeHtml(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  window.loadData = function (from, to) {
    setStatus('Chargement...');
    var labels = {};
    SiteApi.info().then(function (info) {
      info.curves.forEach(function (c) { labels[c.tagId] = c.label; });
      if (!info.curves.length) {
        throw new Error('Aucun tag choisi : éditeur, panneau Sites, menu du site, Tags des courbes.');
      }
      return SiteApi.history({ tags: info.curves.map(function (c) { return c.tagId; }), from: from, to: to, maxPoints: 5000 });
    }).then(function (data) {
      last = SiteApi.historyTable(data, labels);
      document.getElementById('table').innerHTML = '<table><thead><tr>' + last.head.map(function (h) { return '<th>' + escapeHtml(h) + '</th>'; }).join('') +
        '</tr></thead><tbody>' + last.rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + escapeHtml(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
      setStatus(last.rows.length + ' lignes, source : ' + data.source);
    }).catch(function (err) { setStatus(err.message, true); });
  };
  document.getElementById('csv').addEventListener('click', function () {
    if (!last) { return; }
    var csv = [last.head].concat(last.rows).map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(';'); }).join('\\r\\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'historique-${esc(siteName)}.csv';
    a.click();
  });
</script>`;
}

/**
 * api.html: documentation of the API v1 of the server (the API is in the server: api-v1-hub.js, api-v1-site.js),
 * with a form to test the services; the page does not give the data itself
 */
function apiHtml() {
    const base = `/api/v1/sites/${siteName}`;
    const row = (method, path, params, answer) => [method, path, params, answer];
    return document(`API - ${siteName}`, `${navBar('api.html')}
<header>
  <h1>API v1 <small>${esc(siteName)}</small></h1>
  <p class="info">L'API est développée côté serveur (FUXA). Cette page n'est qu'une documentation avec un formulaire de test :
     les pages HTML du site (Courbes, Historiques, Configuration) utilisent ces services avec le script <a href="site-api.js">site-api.js</a>.
     Les données sont séparées par site : chaque adresse contient l'identifiant du site (site_id = <b>${esc(siteName)}</b>).</p>
</header>
<section>
  <h2>Format des réponses</h2>
  ${table(['Cas', 'Code HTTP', 'Corps de la réponse'], [
        ['Succès', '200 (201 pour une création)', '{ "data": ..., "meta": { "site_id": ..., ... } }'],
        ['Requête invalide (paramètre, date, JSON)', '400', '{ "error": { "code": "invalid_request", "message": "...", "details": { "param": ... } } }'],
        ['Accès refusé (sécurité FUXA activée, jeton absent ou expiré)', '401 / 403', 'jeton à envoyer dans l\'en-tête x-access-token'],
        ['Site, tag, graphique, alarme ou service inconnu', '404', 'codes site_not_found, tag_not_found, graph_not_found, alarm_not_found, unknown_service'],
        ['Conflit (site déjà existant)', '409', 'code site_exists'],
        ['Site arrêté ou en démarrage', '503', 'codes site_stopped, site_starting'],
        ['Erreur du serveur', '500 / 502', 'code server_error, site_unavailable']
    ])}
</section>
<section>
  <h2>Sites</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', '/api/v1', '', 'liste des services'),
        row('GET', '/api/v1/sites', '', 'sites : site_id, state (running, stopped, starting), url, pages, fichiers'),
        row('POST', '/api/v1/sites', '{ "site_id": "Nouveau_site" }', 'site créé (201)'),
        row('GET', `/api/v1/sites/{site_id}`, '', 'un site avec ses pages'),
        row('PUT', `/api/v1/sites/{site_id}`, '{ "site_id": "Nouveau_nom" }', 'site renommé'),
        row('DELETE', `/api/v1/sites/{site_id}`, '', 'site supprimé (déplacé dans sites/_supprimes)'),
        row('POST', `/api/v1/sites/{site_id}/start | stop`, '', 'site démarré / arrêté'),
        row('GET', `/api/v1/sites/{site_id}/export`, '', 'dossier du site (.zip)')
    ])}
</section>
<section>
  <h2>Configuration</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', `${base}/config`, '', 'connexions, pages, menu, graphiques, source de l\'historique'),
        row('GET', `${base}/config/graphs`, '', 'graphiques de la page Courbes'),
        row('PUT', `${base}/config/graphs`, '{ "graphs": [ { "title", "mode", "xTag", "series": [ { "tag", "unit", "color", "min", "max" } ], ... } ] }', 'graphiques enregistrés'),
        row('GET', `${base}/config/graph-sets`, '', 'configurations de courbes : id, name, nombre de graphiques, active (par défaut)'),
        row('POST', `${base}/config/graph-sets`, '{ "name": "...", "copyFrom": "id (facultatif)" }', 'configuration créée (201)'),
        row('PUT / DELETE', `${base}/config/graph-sets/{set_id}`, '{ "name": "..." } (PUT)', 'configuration renommée / supprimée'),
        row('POST', `${base}/config/graph-sets/{set_id}/activate`, '', 'configuration affichée par défaut dans la page Courbes'),
        row('GET / PUT', `${base}/config/graph-sets/{set_id}/graphs`, '{ "graphs": [...] } (PUT)', 'graphiques de la configuration'),
        row('GET', `${base}/config/history`, '', 'source de l\'historique (sans mot de passe)'),
        row('PUT', `${base}/config/history`, '{ "source": "fuxa" | "postgres", ... }', 'source enregistrée'),
        row('POST', `${base}/config/history/test`, 'paramètres PostgreSQL', 'tables et colonnes')
    ])}
</section>
<section>
  <h2>Équipements, tags et valeurs</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', `${base}/devices`, '', 'connexions avec leur état (connect-ok, connect-error...)'),
        row('GET', `${base}/tags`, 'search : texte (nom, équipement, adresse, description, catégorie)\ndevice : nom ou id de la connexion\nrecorded : true / false', 'tags : id, name, device, category, address, type, recorded'),
        row('GET', `${base}/tags/{tag}`, 'tag : nom ou id', 'tag avec value et timestamp'),
        row('GET', `${base}/values`, 'tags=nom1,nom2 (tous les tags si absent)', 'valeurs instantanées')
    ])}
</section>
<section>
  <h2>Historiques et courbes</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', `${base}/history`, 'tags=nom1,nom2 (tags des graphiques si absent)\nfrom, to : ms ou date ISO (8 dernières heures si absent, 1 an au plus)\ninterval : une valeur moyenne toutes les n secondes\nmaxPoints : 10 à 200000 (2000 par défaut)', 'séries : tag, count, values [{ t : ms, v : valeur }]'),
        row('GET', `${base}/curves`, 'set : configuration (par défaut si absent)', 'graphiques'),
        row('GET', `${base}/curves/{graph_id}/data`, 'from, to (période du graphique si absent), interval', 'mode temps : values [{ t, v }] ; mode XY : points [{ x, y, t }]')
    ])}
</section>
<section>
  <h2>Alarmes</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', `${base}/alarms`, 'type : highhigh, high, low, info (plusieurs : a,b)\ndevice : équipement\ntag : nom du tag\ntext : texte du message', 'alarmes actives (critiques d’abord) : alarm_id, tag, device, type, priority, critical, text, value, statusText, ontime, acktime, toack ; meta.counts : nombre par priorité'),
        row('GET', `${base}/alarms/history`, 'from, to (24 dernières heures si absent)\ntype, device, tag, text : comme ci-dessus', 'historique : début, fin, acquittement, valeur, état'),
        row('POST', `${base}/alarms/{alarm_id}/ack`, '', 'alarme acquittée'),
        row('GET', `${base}/alarms/config`, '', 'seuils d’alarme des tags : name, tag, device, levels (highhigh, high, low, info)'),
        row('PUT', `${base}/alarms/config/{name}`, '{ "tag": "nom", "levels": { "highhigh": { "enabled": true, "condition": "above | below | between", "value": 3.9, "min", "max", "text", "group", "delay": 5, "ackmode": "ackactive | ackpassive | float" } } }', 'alarme créée (201) ou modifiée'),
        row('DELETE', `${base}/alarms/config/{name}`, '', 'alarme supprimée'),
        row('POST', `${base}/alarms/ack`, '', 'toutes les alarmes acquittées')
    ])}
</section>
<section>
  <h2>Simulateur</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', `${base}/simulator`, '', 'état (en marche, serveur OPC UA, perte de communication), équipements avec valeurs et défauts, types, configuration PostgreSQL'),
        row('PUT', `${base}/simulator/equipments`, '{ "equipments": [ { "id": "P1", "type": "pompe | vanne | reservoir | capteur", "name", "params": { ... } } ] }', 'équipements enregistrés, connexion « Simulateur » et tags sim_... mis à jour'),
        row('POST', `${base}/simulator/preset`, 'replace=true pour remplacer', 'station de pompage type : 2 pompes, réservoir, vanne, capteur de pression'),
        row('POST', `${base}/simulator/start | stop`, '', 'simulation démarrée / arrêtée (les connexions réelles ne changent pas)'),
        row('POST', `${base}/simulator/write`, '{ "equipment": "P1", "variable": "Marche", "value": 1 }', 'commande d’un équipement simulé'),
        row('POST', `${base}/simulator/faults`, '{ "equipment", "fault": "defaut | debit_nul | surconsommation | bloquee | fuite | bloque | hors_plage", "duration": s }', 'défaut simulé (201)'),
        row('DELETE', `${base}/simulator/faults/{equipment}/{fault}`, '', 'défaut supprimé'),
        row('POST / DELETE', `${base}/simulator/communication-loss`, '{ "duration": 30 } (POST)', 'perte de communication simulée / rétablie'),
        row('POST', `${base}/simulator/alarms`, '', 'alarmes de test sur les tags simulés'),
        row('GET / PUT', `${base}/simulator/postgres`, '{ "enabled", "host", "port", "database", "user", "password", "table", "interval" }', 'enregistrement des valeurs simulées dans PostgreSQL'),
        row('POST', `${base}/simulator/postgres/test`, 'paramètres PostgreSQL', 'test de connexion, table créée si absente')
    ])}
</section>
<section>
  <h2>Diagnostic</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', '/api/v1/diagnostic', '', 'communication de tous les sites : état (ok, warning, error, stopped), équipements connectés, dernière donnée, tags sans mise à jour, erreurs'),
        row('GET', `${base}/diagnostic`, '', 'résumé, équipements (état, depuis, dernière donnée, erreurs), tags sans mise à jour, derniers événements'),
        row('GET', `${base}/diagnostic/tags`, 'stale=true : tags sans mise à jour seulement\ndevice : équipement', 'tags : dernière valeur, horodatage de réception/source, qualité, âge, limite, stale'),
        row('GET', `${base}/diagnostic/events`, 'from, to (7 derniers jours si absent)\nlevel : error, warning, info\ndevice : équipement', 'journal : changements d’état des connexions, erreurs et avertissements de communication')
    ])}
</section>
<section>
  <h2>Versions et sauvegardes</h2>
  ${table(['Méthode', 'Adresse', 'Paramètres / corps', 'Réponse (data)'], [
        row('GET', `${base}/versions`, '', 'versions : version_id, date, type (automatique, manuelle, avant restauration, restauration), résumé des modifications'),
        row('POST', `${base}/versions`, '{ "comment": "description" }', 'version manuelle créée (201)'),
        row('GET', `${base}/versions/{version_id}`, '', 'pages, fichiers et modifications par rapport à la version précédente'),
        row('GET', `${base}/versions/{version_id}/changes`, 'with : previous (défaut), current ou version_id', 'modifications : catégorie, élément, action, détails'),
        row('GET', `${base}/versions/{version_id}/diff`, 'file : fichier HTML\nwith : previous, current ou version_id', 'lignes ajoutées (+), supprimées (-), identiques'),
        row('POST', `${base}/versions/{version_id}/restore`, '', 'version restaurée (l\'état actuel est conservé avant)'),
        row('GET', `${base}/backups`, '', 'sauvegardes complètes du dossier du site'),
        row('POST', `${base}/backups`, '{ "comment": "description" }', 'sauvegarde créée (201)'),
        row('GET', `${base}/backups/{backup_id}`, '', 'fichier .zip de la sauvegarde'),
        row('POST', `${base}/backups/{backup_id}/restore`, '', 'dossier du site remplacé par la sauvegarde (le dossier actuel est sauvegardé avant)'),
        row('DELETE', `${base}/backups/{backup_id}`, '', 'sauvegarde supprimée')
    ])}
</section>
<section>
  <h2>Tester</h2>
  <div class="period">
    <select id="method"><option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option></select>
    <input id="path" value="${esc(base)}/tags?search=niveau" size="70">
    <button id="run" class="primary">Envoyer</button>
  </div>
  <div class="period"><textarea id="body" rows="3" cols="90" placeholder='Corps JSON (POST, PUT), ex. { "site_id": "Nouveau_site" }'></textarea></div>
  <p class="info">Exemples :
    <a href="#" data-path="${esc(base)}/config">config</a>,
    <a href="#" data-path="${esc(base)}/devices">devices</a>,
    <a href="#" data-path="${esc(base)}/values">values</a>,
    <a href="#" data-path="${esc(base)}/curves">curves</a>,
    <a href="#" data-path="${esc(base)}/alarms">alarms</a>,
    <a href="#" data-path="/api/v1/sites">sites</a>,
    <a href="#" data-path="${esc(base)}/history?tags=inconnu">erreur 404</a></p>
  <pre id="result">Résultat...</pre>
</section>
<section>
  <h2>Utilisation dans une page HTML du dossier</h2>
  <pre>&lt;script src="site-api.js"&gt;&lt;/script&gt;
&lt;script&gt;
  SiteApi.request('GET', '/tags', undefined, { search: 'niveau' }).then(function (r) { console.log(r.data); });
  SiteApi.values(['niveau_reservoir_s7']).then(function (r) { console.log(r.values); });
  SiteApi.history({ tags: ['niveau_reservoir_s7'], from: new Date(Date.now() - 3600000), to: new Date(), interval: 60 })
    .then(function (r) { console.log(r.series); });
&lt;/script&gt;</pre>
</section>
<script src="site-api.js"></script>
<script>
  document.querySelectorAll('[data-path]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      document.getElementById('method').value = 'GET';
      document.getElementById('path').value = a.getAttribute('data-path');
      document.getElementById('run').click();
    });
  });
  document.getElementById('run').addEventListener('click', function () {
    var method = document.getElementById('method').value, url = document.getElementById('path').value.trim();
    var text = document.getElementById('body').value.trim();
    var result = document.getElementById('result');
    var options = { method: method, headers: {} };
    if (text && method !== 'GET' && method !== 'DELETE') {
      options.headers['Content-Type'] = 'application/json';
      options.body = text;
    }
    try {
      var token = (JSON.parse(sessionStorage.getItem('currentUser')) || {}).token;
      if (token) { options.headers['x-access-token'] = token; }
    } catch (err) { /* no user */ }
    result.textContent = method + ' ' + url + ' ...';
    fetch(url, options).then(function (r) {
      return r.text().then(function (t) {
        var shown = t;
        try { shown = JSON.stringify(JSON.parse(t), null, 2); } catch (err) { /* not JSON */ }
        result.textContent = 'HTTP ' + r.status + '\\n' + shown;
      });
    }).catch(function (err) { result.textContent = err.message; });
  });
</script>`);
}

/** versions.html: versions of the site and full backups of its folder (versions.js, API v1) */
/** diagnostic.html: communication of the sites, equipments, tags without update, errors (diagnostic.js, API v1) */
/** commandes.html: remote commands of the equipments (commands.js, commandes.js, API v1) */
function commandsHtml() {
    return document(`Commandes - ${siteName}`, `${navBar('commandes.html')}
<header>
  <h1>Commandes <small>${esc(siteName)}</small></h1>
  <p class="info">Commandes à distance des équipements : marche / arrêt, modes automatique / manuel et consignes. Chaque commande vérifie vos droits,
     les verrouillages et la connexion de l’équipement, puis attend le retour d’état de l’automate. Les protections locales de l’automate restent prioritaires :
     une commande SCADA ne les contourne jamais.</p>
</header>
<div id="commands-app"></div>
<script src="site-api.js"></script>
<script src="commandes.js"></script>`);
}

/** simulateur.html: integrated simulator of equipments (simulator.js, simulateur.js, API v1) */
function simulatorHtml() {
    return document(`Simulateur - ${siteName}`, `${navBar('simulateur.html')}
<header>
  <h1>Simulateur <small>${esc(siteName)}</small></h1>
  <p class="info">Environnement de simulation intégré : équipements virtuels (pompes, vannes, réservoirs, capteurs), défauts, pertes de communication
     et alarmes de test, pour tester le site sans automate réel. Actualisé toutes les 2 secondes.</p>
</header>
<div id="simulator-app" data-site="${esc(siteName)}"></div>
<script src="site-api.js"></script>
<script src="simulateur.js"></script>`);
}

function diagnosticHtml() {
    return document(`Diagnostic - ${siteName}`, `${navBar('diagnostic.html')}
<header>
  <h1>Diagnostic <small>${esc(siteName)}</small></h1>
  <p class="info">Suivi technique : état de la communication de chaque site et de chaque équipement (automates, serveurs OPC UA...),
     dernière donnée reçue, tags sans mise à jour et journal des erreurs de communication. Actualisé toutes les 10 secondes.</p>
</header>
<div id="diagnostic-app" data-site="${esc(siteName)}"></div>
<script src="site-api.js"></script>
<script src="diagnostic.js"></script>`);
}

function maintenanceHtml() {
    return document(`Maintenance - ${siteName}`, `${navBar('maintenance.html')}
<header>
  <h1>Maintenance industrielle <small>${esc(siteName)}</small></h1>
  <p class="info">Dossiers d’équipements, documentation PDF, interventions et pannes, maintenance préventive, pièces de rechange et indicateurs de fonctionnement.
     Les données sont propres à ce site. Associez des tags FUXA pour afficher l’état, les défauts, le compteur horaire et la disponibilité.</p>
</header>
<div id="maintenance-app" data-site="${esc(siteName)}"></div>
<script src="site-api.js"></script>
<script src="maintenance.js"></script>`);
}

function versionsHtml() {
    return document(`Versions - ${siteName}`, `${navBar('versions.html')}
<header>
  <h1>Versions et sauvegardes <small>${esc(siteName)}</small></h1>
  <p class="info">Une version du site est conservée à chaque enregistrement de l'éditeur : pages, connexions, tags, alarmes, graphiques,
     configurations et fichiers HTML. Les enregistrements faits à moins de 5 minutes d'intervalle sont regroupés.
     Une sauvegarde complète contient tout le dossier du site (avec l'historique des valeurs) ; une sauvegarde automatique est faite chaque jour.</p>
</header>
<div id="versions-app" data-site="${esc(siteName)}"></div>
<script src="site-api.js"></script>
<script src="versions.js"></script>`);
}

/** graphs of the page Courbes (graphs.js): summary and editor (configuration-graphes.js) */
function curvesSection(project) {
    const allTags = [];
    const names = {};
    Object.values(project.devices || {}).forEach(device => Object.values(device.tags || {}).forEach(tag => {
        if (!tag.sysType) {
            allTags.push({ id: tag.id, name: tag.name });
            names[tag.id] = tag;
        }
    }));
    const view = ((project.hmi && project.hmi.views) || []).find(v => v.id === CURVES_VIEW);
    const item = Object.values((view && view.items) || {}).find(i => i.type === 'svg-ext-html_chart' && i.property && i.property.id);
    const chart = item ? (project.charts || []).find(c => c.id === item.property.id) : null;
    const lines = ((chart && chart.lines) || []).map(line => ({ id: line.id, name: line.name, label: line.label, color: line.color }));
    let list = [];
    try {
        // graphs of all the configurations of graphs
        const graphs = require('./graphs');
        graphs.listSets(siteSettings, allTags, lines).forEach(set => {
            graphs.get(siteSettings, allTags, lines, set.id).forEach(g => list.push(Object.assign({ setName: set.name + (set.active ? ' (par défaut)' : '') }, g)));
        });
    } catch (err) {
        logger.error(`site files: graphs ${err}`);
    }
    const tagText = id => {
        const tag = names[id];
        return tag ? `${tag.name}${tag.daq && tag.daq.enabled ? '' : ' (non enregistré)'}` : id;
    };
    const limits = (min, max) => min === null && max === null ? 'auto' : `${min === null ? 'auto' : min} à ${max === null ? 'auto' : max}`;
    return `<section id="graphes">
  <h2>Graphiques de la page Courbes</h2>
  ${table(['Configuration', 'Graphique', 'Mode', 'Tags (libellé, unité, limites Y)', 'Période', 'Échantillonnage', 'Options'], list.map(g => [
        g.setName,
        g.title,
        g.mode === 'xy' ? `XY : en fonction de ${tagText(g.xTag)}${g.xUnit ? ` (${g.xUnit})` : ''}, X : ${limits(g.xMin, g.xMax)}` : 'temps',
        g.series.map(x => `${tagText(x.tag)} : ${x.label || ''}${x.unit ? ` (${x.unit})` : ''}, ${limits(x.min, x.max)}`).join('\n'),
        g.period.type === 'fixed' ? `du ${new Date(g.period.from).toLocaleString('fr-FR')} au ${new Date(g.period.to).toLocaleString('fr-FR')}` : `${g.period.hours} dernière(s) heure(s)`,
        g.interval ? `${g.interval} s` : 'toutes les valeurs',
        [g.legend ? 'légende' : '', g.grid ? 'grille' : '', g.tooltip ? 'valeurs au survol' : ''].filter(x => x).join(', ')
    ]))}
  <h3>Configurer les graphiques</h3>
  <div id="graphs-editor"></div>
</section>
<script src="site-api.js"></script>
<script src="configuration-graphes.js"></script>`;
}

function itemsTable(items, tags) {
    if (!items.length) {
        return '<p class="empty">Aucun objet.</p>';
    }
    return table(['Nom', 'Type', 'Tag', 'Propriétés'], items.map(item => {
        const property = Object.assign({}, item.property);
        const tag = tags[property.variableId] || property.variableId || '';
        delete property.variableId;
        return [item.name || item.id, typeName(item.type), tag, flatten(property, tags)];
    }));
}

function listSection(title, list, row, head) {
    const values = Array.isArray(list) ? list : Object.values(list || {});
    if (!values.length) {
        return '';
    }
    return `<section><h2>${esc(title)} (${values.length})</h2>${table(head, values.map(row))}</section>`;
}

/** id of tag -> "device / name" */
function tagNames(project) {
    const names = {};
    Object.values(project.devices || {}).forEach(device => {
        Object.values(device.tags || {}).forEach(tag => {
            names[tag.id] = `${device.name} / ${tag.name}`;
        });
    });
    return names;
}

function viewName(views, id) {
    if (!id) {
        return '';
    }
    const view = views.find(v => v.id === id);
    return view ? view.name : id;
}

function typeName(type) {
    return String(type || '').replace(/^svg-ext-/, '').replace(/^html_/, '').replace(/^proceng-/, '');
}

/** properties as "key: value" lines, empty values removed, tag ids replaced by the tag names */
function flatten(value, tags = {}, prefix = '') {
    if (value === null || value === undefined || value === '') {
        return '';
    }
    if (typeof value !== 'object') {
        return `${prefix}${tags[value] || value}`;
    }
    const lines = [];
    const entries = Array.isArray(value) ? value.map((v, i) => [String(i + 1), v]) : Object.entries(value);
    entries.forEach(([key, v]) => {
        if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) ||
            (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) {
            return;
        }
        if (typeof v === 'object') {
            const inner = flatten(v, tags, '');
            if (inner) {
                lines.push(`${key}: { ${inner.split('\n').join(', ')} }`);
            }
        } else {
            lines.push(`${key}: ${tags[v] || v}`);
        }
    });
    return prefix + lines.join('\n');
}

function table(head, rows) {
    if (!rows.length) {
        return '<p class="empty">Aucun élément.</p>';
    }
    return `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
${rows.map(row => `<tr>${row.map(cell => `<td>${esc(cell).replace(/\n/g, '<br>')}</td>`).join('')}</tr>`).join('\n')}
</tbody></table>`;
}

/** full definition, readable by a program: <script type="application/json"> */
function jsonBlock(id, value) {
    const json = JSON.stringify(value, null, 1).replace(/</g, '\\u003c');
    return `<details><summary>Définition complète (JSON)</summary><pre>${esc(JSON.stringify(value, null, 2))}</pre></details>
<script type="application/json" id="${id}">${json}</script>`;
}

/**
 * navigation bar of the files of the site: back, mode exploitation (supervision) / mode édition (editor), pages of the
 * folder (in the order of the menu, written again at each save: new pages are added), and a list to go to another site
 * (on the last page seen in that site, kept in the browser for each site)
 */
function navBar(current) {
    const base = `/site/${encodeURIComponent(siteName)}`;
    const link = (href, text, active, title, bkcolor) => `<a href="${href}"${active ? ' class="active"' : ''}${title ? ` title="${esc(title)}"` : ''}${bkcolor ? ` style="background:${esc(bkcolor)}"` : ''}>${esc(text)}</a>`;
    // custom-SCADA: sub-pages are shown inside a dropdown under their parent page
    const groupedFiles = new Set(navGroups.reduce((all, group) => all.concat(group.children.map(child => child.file)), []));
    const parents = new Map(navGroups.map(group => [group.parent.file, group]));
    const pages = navFiles.filter(f => !groupedFiles.has(f.file)).map(f => {
        const group = parents.get(f.file);
        if (!group) {
            return link(f.file, f.page, f.file === current);
        }
        const open = group.children.some(child => child.file === current) ? ' open' : '';
        const bg = (group.item && group.item.bkcolor) || '#ffffff';
        const children = group.children.map(child => link(child.file, child.page, child.file === current, null, child.bkcolor)).join('');
        return `<details class="sitenav-dropdown"${open}><summary>${esc(f.page)} &#9662;</summary>` +
            `<div class="sitenav-dropdown-list" style="background:${esc(bg)}">${link(f.file, f.page, f.file === current)}${children}</div></details>`;
    }).join('');
    return `<nav class="sitenav" id="sitenav" data-site="${esc(siteName)}" data-file="${esc(current)}">
  <a href="${base}/home" class="back" onclick="if (history.length > 1 && document.referrer) { history.back(); return false; }">&#8592; Retour</a>
  ${link(`${base}/home`, '▶ Exploitation', false, 'Mode exploitation : supervision du site (dernière page consultée)')}
  <span class="sep"></span>${pages}${link('commandes.html', 'Commandes', current === 'commandes.html')}${link('maintenance.html', 'Maintenance', current === 'maintenance.html')}${link('diagnostic.html', 'Diagnostic', current === 'diagnostic.html')}${link('simulateur.html', 'Simulateur', current === 'simulateur.html')}${link('versions.html', 'Versions', current === 'versions.html')}${link('api.html', 'API', current === 'api.html')}<a class="deploy-action" href="/deployment?site=${encodeURIComponent(siteName)}" title="Déployer le site ${esc(siteName)}">Déployer</a>
  <span class="sep"></span>${link(`${base}/editor`, '✎ Édition', false, 'Mode édition : éditeur FUXA du site')}
  <span style="flex:1"></span>
  ${link('/alarmes', 'Alarmes des sites', false, 'Alarmes, statistiques et notifications de tous les sites')}
  <label class="site-switch" title="Passer à un autre site (sur sa dernière page consultée)">Site <select id="site-switch"><option>${esc(siteName)}</option></select></label>
  <span id="nav-user" class="site-switch"></span>
</nav>
<script>
  (function () {
    var nav = document.getElementById('sitenav');
    if (window.self !== window.top) { nav.style.display = 'none'; return; }
    var site = nav.getAttribute('data-site'), file = nav.getAttribute('data-file');
    // user connected (central accounts): name, role on this site, accounts (administrators), logout
    fetch('/api/v1/auth/status', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (r) {
      var box = document.getElementById('nav-user'), u = r.data && r.data.user;
      if (!u) {
        box.innerHTML = r.data && !r.data.setup ? '<a href="/connexion?next=' + encodeURIComponent(location.pathname) + '">Connexion</a>' : '';
        return;
      }
      fetch('/api/v1/auth/me', { credentials: 'same-origin' }).then(function (m) { return m.json(); }).then(function (m) {
        var role = ((m.data && m.data.siteRoles) || []).filter(function (x) { return x.site === site; })[0];
        var name = String(u.name || u.username).replace(/[&<>"]/g, '');
        box.innerHTML = '&#128100; ' + name + (role ? ' (' + role.role + ')' : '') + (u.admin ? ' <a href="/comptes">Comptes</a>' : '') + ' <a href="#" id="nav-logout">Déconnexion</a>';
        document.getElementById('nav-logout').addEventListener('click', function (e) {
          e.preventDefault();
          fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' }).then(function () { location.href = '/connexion'; });
        });
      });
    }).catch(function () { /* no accounts */ });
    var key = function (name) { return 'site-last-file:' + name; };
    try { localStorage.setItem(key(site), file); } catch (err) { /* private mode */ }
    var select = document.getElementById('site-switch');
    fetch('/api/v1/sites').then(function (r) { return r.json(); }).then(function (r) {
      var sites = r.data || [];
      select.innerHTML = sites.map(function (s) {
        var name = String(s.site_id).replace(/[&<>"]/g, '');
        return '<option value="' + name + '"' + (s.site_id === site ? ' selected' : '') + (s.state === 'running' ? '' : ' disabled') + '>' + name + (s.state === 'running' ? '' : ' (arrêté)') + '</option>';
      }).join('');
      select.addEventListener('change', function () {
        var target = sites.filter(function (s) { return s.site_id === select.value; })[0];
        if (!target) { return; }
        var files = (target.files || []).map(function (f) { return f.file; });
        var last = null;
        try { last = localStorage.getItem(key(target.site_id)); } catch (err) { /* private mode */ }
        // the last page seen in the site, else the same page, else its home page
        var page = last && files.indexOf(last) >= 0 ? last : files.indexOf(file) >= 0 ? file : files.indexOf('accueil.html') >= 0 ? 'accueil.html' : files[0];
        location.href = '/site/' + encodeURIComponent(target.site_id) + '/fichiers/' + (page || '');
      });
    }).catch(function () { select.disabled = true; });
  })();
</script>`;
}

function document(title, body) {
    return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<base href="/site/${encodeURIComponent(siteName)}/fichiers/">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  body { font-family: Arial, sans-serif; margin: 20px; color: #222; background: #f4f5f7; }
  h1 { color: #0d47a1; margin: 0 0 4px 0; } h1 small { color: #666; font-size: 60%; margin-left: 10px; }
  h2 { color: #1f3864; border-bottom: 2px solid #1f3864; padding-bottom: 4px; margin-top: 28px; }
  h3 { color: #2e74b5; margin-top: 18px; }
  .info { color: #555; font-size: 13px; }
  .synoptic { overflow: auto; border: 1px solid #bbb; max-width: 100%; }
  table { border-collapse: collapse; width: 100%; background: #fff; font-size: 13px; }
  th { background: #1f3864; color: #fff; text-align: left; padding: 5px 8px; }
  td { border: 1px solid #ccc; padding: 4px 8px; vertical-align: top; }
  .empty { color: #888; font-style: italic; }
  details { margin-top: 24px; } pre { background: #fff; border: 1px solid #ccc; padding: 10px; overflow: auto; max-height: 400px; font-size: 12px; }
  .period { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0; }
  .period input, .period select { padding: 4px; } .period button, button { padding: 5px 12px; cursor: pointer; }
  button.primary { background: #1e88e5; color: #fff; border: none; border-radius: 3px; }
  .status { font-size: 13px; color: #555; } .status.error { color: #c62828; font-weight: bold; }
  .chart { width: 100%; height: 420px; background: #fff; border: 1px solid #ccc; display: block; }
  .legend { display: flex; flex-wrap: wrap; gap: 16px; margin: 6px 0; font-size: 13px; }
  .legend i { display: inline-block; width: 22px; height: 4px; margin-right: 6px; vertical-align: middle; }
  .history { max-height: 520px; overflow: auto; }
  .graph-card { background: #fff; border: 1px solid #cfd8dc; border-radius: 6px; padding: 10px 14px; margin: 14px 0; }
  .graph-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; } .graph-head h3 { margin: 4px 0; }
  .graph-card .chart { height: 360px; }
  .legend-item { cursor: pointer; user-select: none; } .legend-item.off { opacity: 0.4; text-decoration: line-through; }
  .legend small { color: #78909c; }
  .pan-bar { position: relative; height: 16px; margin: 6px 0 2px; background: #e3e8ef; border-radius: 8px; cursor: pointer; user-select: none; touch-action: none; }
  .pan-thumb { position: absolute; top: 0; bottom: 0; min-width: 24px; background: #90a4ae; border-radius: 8px; cursor: grab; }
  pre.diff { max-height: 520px; padding: 0; } pre.diff span { display: block; padding: 0 8px; white-space: pre-wrap; word-break: break-all; }
  pre.diff i { display: inline-block; min-width: 70px; color: #90a4ae; font-style: normal; }
  .d-add { background: #e8f5e9; color: #1b5e20; } .d-del { background: #ffebee; color: #b71c1c; } .d-skip { color: #90a4ae; font-style: italic; background: #f5f5f5; }
  .lvl { display: inline-block; padding: 1px 8px; border-radius: 10px; color: #fff; font-size: 12px; font-weight: bold; }
  .lvl-highhigh { background: #c62828; color: #fff; } .lvl-high { background: #ef6c00; color: #fff; } .lvl-low { background: #f9a825; color: #222; } .lvl-info { background: #1565c0; color: #fff; }
  tr.row-critical td { background: #ffebee; } tr.row-critical td:first-child { border-left: 4px solid #c62828; }
  .alarm-counts { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; } .alarm-counts .cnt { padding: 6px 12px; border-radius: 6px; font-weight: bold; }
  .alarm-counts .toack { background: #eceff1; color: #37474f; }
  .blink { animation: blink 1s step-start infinite; } @keyframes blink { 50% { opacity: 0.45; } }
  .tabs { display: flex; gap: 4px; border-bottom: 2px solid #1f3864; margin: 12px 0 6px; }
  .tabs button { border: 1px solid #cfd8dc; border-bottom: none; background: #eceff1; border-radius: 6px 6px 0 0; padding: 7px 16px; }
  .tabs button.on { background: #1f3864; color: #fff; border-color: #1f3864; }
  .cmd-grid { display: flex; flex-wrap: wrap; gap: 12px; margin: 10px 0; }
  .cmd-card { background: #fff; border: 1px solid #cfd8dc; border-radius: 6px; padding: 10px 14px; width: 330px; font-size: 13px; }
  .cmd-card h3 { margin: 0 0 4px; font-size: 15px; } .cmd-card .eq { color: #78909c; font-size: 12px; }
  .cmd-card .state { margin: 6px 0; } .cmd-card .state b { font-size: 16px; color: #1f3864; }
  .cmd-card .btns { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; } .cmd-card .btns button { flex: 1; padding: 7px; }
  .cmd-card.locked { border-color: #ffb74d; } .cmd-card.off { opacity: 0.6; }
  .lock { color: #e65100; font-size: 12px; margin: 2px 0; } .wait { color: #0d47a1; font-weight: bold; }
  .hbar { display: flex; align-items: center; gap: 8px; margin: 3px 0; font-size: 13px; } .hbar span:first-child { min-width: 160px; }
  .hbar i { display: inline-block; height: 14px; background: #1f3864; border-radius: 3px; min-width: 2px; }
  .sc-cond { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 4px 0; }
  .src { font-size: 11px; color: #546e7a; background: #eceff1; border-radius: 8px; padding: 0 6px; margin-left: 4px; }
  .st { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 12px; font-weight: bold; }
  .st-ok { background: #e8f5e9; color: #1b5e20; } .st-warning { background: #fff3e0; color: #e65100; } .st-error { background: #ffebee; color: #b71c1c; }
  .st-off { background: #eceff1; color: #546e7a; } .st-info { background: #e3f2fd; color: #0d47a1; }
  .diag-cards { display: flex; flex-wrap: wrap; gap: 10px; margin: 10px 0; }
  .diag-cards .card { background: #fff; border: 1px solid #cfd8dc; border-radius: 6px; padding: 10px 14px; min-width: 170px; font-size: 13px; color: #546e7a; }
  .diag-cards .card b { display: block; font-size: 22px; color: #1f3864; margin-top: 4px; } .diag-cards .card small { display: block; }
  .bad { color: #c62828 !important; font-weight: bold; }
  .graph-card.card-fault { border-color: #e57373; box-shadow: 0 0 0 2px #ffcdd2; }
  button.fault-on { background: #c62828; color: #fff; border: none; border-radius: 3px; }
  .sets-bar { background: #e8eef7; border-radius: 6px; padding: 6px 10px; }
  .picker-back { position: fixed; inset: 0; background: rgba(0,0,0,0.35); z-index: 50; display: flex; align-items: center; justify-content: center; }
  .picker { background: #fff; border-radius: 8px; padding: 12px 16px; width: min(1000px, 94vw); max-height: 88vh; display: flex; flex-direction: column; box-shadow: 0 6px 24px rgba(0,0,0,0.3); }
  .picker-list { overflow: auto; flex: 1; min-height: 120px; border: 1px solid #ddd; }
  .pan-labels { display: flex; justify-content: space-between; font-size: 12px; color: #607d8b; }
  .sitenav { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: -20px -20px 18px -20px; padding: 8px 20px; background: #1f3864; position: sticky; top: 0; z-index: 10; }
  .sitenav a { color: #fff; text-decoration: none; padding: 5px 10px; border-radius: 3px; font-size: 14px; }
  .sitenav a:hover { background: rgba(255,255,255,0.15); } .sitenav a.active { background: #1e88e5; }
  .sitenav a.deploy-action { background: #2e7d32; font-weight: bold; } .sitenav a.deploy-action:hover { background: #256628; }
  .sitenav a.back { font-weight: bold; border: 1px solid rgba(255,255,255,0.5); margin-right: 6px; }
  .sitenav .site-switch { color: #fff; font-size: 13px; } .sitenav select { margin-left: 4px; padding: 3px; }
  .sitenav .sep { width: 1px; height: 20px; background: rgba(255,255,255,0.35); margin: 0 6px; }
  .sitenav details.sitenav-dropdown { position: relative; display: inline-flex; align-items: center; margin-top: 0; }
  .sitenav details.sitenav-dropdown > summary { color: #fff; cursor: pointer; padding: 5px 10px; border-radius: 3px; font-size: 14px; line-height: 16px; display: inline-flex; align-items: center; list-style: none; }
  .sitenav details.sitenav-dropdown > summary::-webkit-details-marker { display: none; }
  .sitenav details.sitenav-dropdown > summary:hover { background: rgba(255,255,255,0.15); }
  .sitenav .sitenav-dropdown-list { position: absolute; top: 100%; left: 0; z-index: 20; min-width: 190px; background: #fff; border: 1px solid #cfd8dc; border-radius: 4px; box-shadow: 0 4px 12px rgba(0,0,0,0.2); padding: 4px; }
  .sitenav .sitenav-dropdown-list a { display: block; color: #1f3864; padding: 6px 10px; }
  .sitenav .sitenav-dropdown-list a:hover { background: #e3f2fd; }
  .sitenav .sitenav-dropdown-list a.active { background: #1e88e5; color: #fff; }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

function dateText() {
    return new Date().toLocaleString('fr-FR');
}

function esc(text) {
    return String(text === null || text === undefined ? '' : text)
        .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
}

module.exports = {
    init: init,
    /** write the files again (after a change outside of the project, like the source of the history) */
    refresh: () => runtime && schedule()
};
