import { StringOption } from 'necord';

export class GitMapSetDto {
  @StringOption({
    name: 'repo',
    description: 'Repository as owner/name',
    required: true,
    max_length: 200,
  })
  public readonly repo!: string;

  @StringOption({
    name: 'branch',
    description: 'Branch name, e.g. dev, staging, master',
    required: true,
    max_length: 100,
  })
  public readonly branch!: string;

  @StringOption({
    name: 'status',
    description: 'Notion Status value to set, e.g. Develop',
    required: true,
    max_length: 100,
  })
  public readonly status!: string;
}

export class GitMapRemoveDto {
  @StringOption({
    name: 'repo',
    description: 'Repository as owner/name',
    required: true,
    max_length: 200,
  })
  public readonly repo!: string;

  @StringOption({
    name: 'branch',
    description: 'Branch name',
    required: true,
    max_length: 100,
  })
  public readonly branch!: string;
}

export class GitMapRepoDto {
  @StringOption({
    name: 'repo',
    description: 'Repository as owner/name',
    required: true,
    max_length: 200,
  })
  public readonly repo!: string;
}

export class GitMapListDto {
  @StringOption({
    name: 'repo',
    description: 'Filter to one repository (owner/name), defaults to all',
    required: false,
    max_length: 200,
  })
  public readonly repo?: string;
}
