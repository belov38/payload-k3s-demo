import * as migration_20260824_002342_initial from './20260824_002342_initial';
import * as migration_20260824_005154_oauth2_proxy_users from './20260824_005154_oauth2_proxy_users';
import * as migration_20260824_081031_factorio_servers from './20260824_081031_factorio_servers';

export const migrations = [
  {
    up: migration_20260824_002342_initial.up,
    down: migration_20260824_002342_initial.down,
    name: '20260824_002342_initial',
  },
  {
    up: migration_20260824_005154_oauth2_proxy_users.up,
    down: migration_20260824_005154_oauth2_proxy_users.down,
    name: '20260824_005154_oauth2_proxy_users',
  },
  {
    up: migration_20260824_081031_factorio_servers.up,
    down: migration_20260824_081031_factorio_servers.down,
    name: '20260824_081031_factorio_servers'
  },
];
