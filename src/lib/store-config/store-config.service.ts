import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { access, mkdir } from 'fs/promises';
import { cwd } from 'process';

export enum rootpath {
  localStorePath = 'LOCAL_STORE_PATH',
  awsS3 = 'AWS_S3',
  googleCloudStorage = 'GOOGLE_CLOUD_STORAGE',
  azureBlobStorage = 'AZURE_BLOB_STORAGE',
  ftp = 'FTP',
  webdav = 'WEBDAV',
}

export type storePath = {
  rootPath: rootpath;
  pathName: string;
};

@Injectable()
export class StoreConfigService {
  private readonly logger = new Logger(StoreConfigService.name);
  constructor(private readonly configService: ConfigService) {}
  private async get(key: string) {
    return await this.configService.get(key);
  }

  // first we need to check the store type and create
  // Swich steament this function
  async storePath(storePath: storePath) {
    // switch statement with path
    switch (storePath.rootPath) {
      case rootpath.localStorePath:
        return await this.localStorePath(storePath);
      default:
        return null;
    }
  }

  // create local store path microservice function to another node
  private async localStorePath(storePath: storePath) {
    try {
      const storePathUrl: string = await this.get(storePath.rootPath);
      // create local store path if not exist with RootPath
      await this.createLocalStorePath(storePathUrl);
      // create local store path if not exist with storagePath
      // create pathName Idintify uuid
      storePath.pathName = `${storePath.pathName}_${randomUUID()}`;
      await this.createLocalStorePath(storePathUrl + '/' + storePath.pathName);
      return {
        rootPath: storePath.rootPath,
        storagePath: storePath.pathName,
      };
    } catch (error) {
      this.logger.error(
        'Local Store Path Function Error with [ store-config service ] file ',
        error,
      );
      return null;
    }
  }
  // create and read local path
  private async createLocalStorePath(path: string) {
    const findAbsPath = cwd();
    try {
      await access(`${findAbsPath}/${path}`);
      return `${findAbsPath}/${path}`;
    } catch (error) {
      await mkdir(`${findAbsPath}/${path}`);
      return `${findAbsPath}/${path}`;
    }
  }
  // this local Store Path system End this functionality Area
}
