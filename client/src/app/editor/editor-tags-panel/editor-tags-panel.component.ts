import { Component, EventEmitter, Output } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { EndPointApi } from '../../_helpers/endpointapi';
import { ProjectService } from '../../_services/project.service';
import { Device } from '../../_models/device';

/**
 * custom-SCADA: panel "Tags du site" of the editor: library of the tags of the site (one definition per tag,
 * used by all the pages), search and filters, several tags selected, where each tag is used (pages, charts,
 * alarms, graphs, commands, scenarios), opening of a page that uses it, change of its definition (connections)
 */
@Component({
    selector: 'app-editor-tags-panel',
    templateUrl: './editor-tags-panel.component.html',
    styleUrls: ['./editor-tags-panel.component.scss']
})
export class EditorTagsPanelComponent {

    /** page of the editor to open (page that uses a tag) */
    @Output() selectPage = new EventEmitter<string>();

    search = '';
    device = '';
    category = '';
    selected = new Set<string>();
    /** tag whose usages are shown, and the usages of the selected tags */
    usages: Record<string, TagUsages> = null;
    loading = false;
    error = '';

    constructor(private projectService: ProjectService,
                private http: HttpClient,
                private router: Router) {
    }

    get devices(): Device[] {
        return Object.values(this.projectService.getDevices() || {});
    }

    get categories(): string[] {
        return Array.from(new Set(this.devices.map(d => d.type))).sort();
    }

    /** tags of the site with the search and the filters */
    get tags(): PanelTag[] {
        const text = this.search.trim().toLowerCase();
        const list: PanelTag[] = [];
        this.devices.filter(d => (!this.device || d.id === this.device) && (!this.category || d.type === this.category)).forEach(d => {
            Object.values(d.tags || {}).forEach(t => {
                if (!text || [t.name, t.address, t.description, t.id].some(v => String(v || '').toLowerCase().includes(text))) {
                    list.push({ id: t.id, name: t.name, address: t.address, type: t.type, device: d.name, deviceId: d.id });
                }
            });
        });
        return list.sort((a, b) => a.name.localeCompare(b.name));
    }

    trackTag(index: number, tag: PanelTag) {
        return tag.id;
    }

    toggle(tag: PanelTag) {
        if (this.selected.has(tag.id)) {
            this.selected.delete(tag.id);
        } else {
            this.selected.add(tag.id);
        }
    }

    selectAll(tags: PanelTag[]) {
        const all = tags.every(t => this.selected.has(t.id));
        tags.forEach(t => all ? this.selected.delete(t.id) : this.selected.add(t.id));
    }

    /** usages of one tag, or of the selected tags */
    showUsages(ids: string[]) {
        if (!ids.length) {
            return;
        }
        this.loading = true;
        this.error = '';
        this.http.get<{ data: Record<string, TagUsages> }>(`${EndPointApi.getURL()}/api/v1/tags/usages`, { params: { tags: ids.join(',') } }).subscribe({
            next: answer => {
                this.usages = answer.data;
                this.loading = false;
            },
            error: () => {
                this.error = 'editor.tags-usages-error';
                this.loading = false;
            }
        });
    }

    showSelectedUsages() {
        this.showUsages(Array.from(this.selected));
    }

    get usageList(): TagUsages[] {
        return Object.values(this.usages || {});
    }

    onOpenUsage(usage: TagUsage) {
        if (usage.viewId) {
            this.selectPage.emit(usage.viewId);
        }
    }

    /**
     * definition of the tag in the page Connections of FUXA (the changes are seen by all the pages);
     * without tag: the page Connections only
     */
    onEditTag(tag?: PanelTag) {
        this.router.navigate(['/device'], tag ? { queryParams: { device: tag.deviceId, tag: tag.id } } : {});
    }

    copySelected() {
        const names = this.tags.filter(t => this.selected.has(t.id)).map(t => t.name).join('\n');
        navigator.clipboard?.writeText(names);
    }
}

interface PanelTag {
    id: string;
    name: string;
    address: string;
    type: string;
    device: string;
    deviceId: string;
}

export interface TagUsage {
    type: 'page' | 'chart' | 'alarm' | 'script' | 'report' | 'graph' | 'command' | 'scenario';
    page?: string;
    viewId?: string;
    object?: string;
    name?: string;
    set?: string;
}

export interface TagUsages {
    id: string;
    name: string;
    device: string;
    count: number;
    usages: TagUsage[];
}
