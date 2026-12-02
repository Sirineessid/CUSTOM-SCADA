import { Component, AfterViewInit, OnDestroy } from '@angular/core';
import { MatDialogRef as MatDialogRef } from '@angular/material/dialog';
import { TranslateService } from '@ngx-translate/core';
import { Subscription, firstValueFrom } from 'rxjs';

import { ResourceGroup, Resources, ResourceType } from '../../_models/resources';
import { ResourcesService } from '../../_services/resources.service';
import { EndPointApi } from '../../_helpers/endpointapi';
import { removeBackground } from './remove-background';

@Component({
    selector: 'app-lib-images',
    templateUrl: './lib-images.component.html',
    styleUrls: ['./lib-images.component.css']
})
export class LibImagesComponent implements AfterViewInit, OnDestroy {
    private endPointConfig: string = EndPointApi.getURL();
    resImages?: ResourceGroup[];
    subscription: Subscription;

    /** custom-SCADA: images added to the library (category = folder of server/_images, shared by all the sites) */
    group = '';
    removeBg = true;
    progress = '';
    error = '';

    constructor(
        private dialogRef: MatDialogRef<LibImagesComponent>,
        private resourcesService: ResourcesService,
        private translateService: TranslateService) { }

    ngAfterViewInit() {
        this.loadResources();
    }

    ngOnDestroy() {
        try {
            this.subscription.unsubscribe();
        } catch (err) {
            console.error(err);
        }
    }

    loadResources() {
        this.subscription?.unsubscribe();
        this.subscription = this.resourcesService.getResources(ResourceType.images).subscribe((result: Resources) => {
            const groups = result?.groups || [];
            groups.forEach(group => {
                group.items.forEach(item => {
                    // path in the library, used to remove the image
                    item.label = item.path;
                    item.path = `${this.endPointConfig}/${item.path}`;
                });
            });
            this.resImages = groups;
        }, err => {
            console.error('get Resources images error: ' + err);
        });
    }

    onSelect(imgPath: string) {
        this.dialogRef.close(imgPath);
    }

    onNoClick(): void {
        this.dialogRef.close();
    }

    isVideo(path: string): boolean {
        return this.resourcesService.isVideo(path);
    }

    /**
     * images chosen one by one (category of the field), or a folder: each sub-folder is a category,
     * the images directly in the folder go in the category named as the folder
     */
    async onAddFiles(event: Event, folder: boolean) {
        const input = event.target as HTMLInputElement;
        const files = Array.from(input.files || []).filter(f => /\.(png|jpe?g|gif|svg)$/i.test(f.name));
        input.value = '';
        const group = this.group.trim() || this.translateService.instant('resources.lib-default-group');
        if (!files.length) {
            this.error = 'resources.lib-no-image';
            return;
        }
        this.error = '';
        let done = 0, failed = 0;
        for (const file of files) {
            this.progress = this.translateService.instant('resources.lib-adding', { done, count: files.length });
            const parts = ((file as any).webkitRelativePath || '').split('/');
            const fileGroup = folder ? (parts.length > 2 ? parts[parts.length - 2] : parts[0]) || group : group;
            try {
                const data = /\.svg$/i.test(file.name) ? await file.text()
                    : this.removeBg && !/\.gif$/i.test(file.name) ? await removeBackground(file) : await readDataUrl(file);
                await firstValueFrom(this.resourcesService.addLibraryImage(fileGroup, file.name, data));
                done++;
            } catch (err) {
                console.error(file.name, err);
                failed++;
            }
        }
        this.progress = this.translateService.instant('resources.lib-added', { done, failed });
        this.loadResources();
    }

    onRemove(event: MouseEvent, path: string, name: string) {
        event.stopPropagation();
        if (!confirm(this.translateService.instant('resources.lib-remove-confirm', { name }))) {
            return;
        }
        this.resourcesService.removeLibraryImage(path).subscribe(() => this.loadResources());
    }
}

function readDataUrl(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}
