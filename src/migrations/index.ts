import * as migration_20260824_002342_initial from './20260824_002342_initial';
import * as migration_20260824_005154_oauth2_proxy_users from './20260824_005154_oauth2_proxy_users';

export const migrations = [
  {
    up: migration_20260824_002342_initial.up,
    down: migration_20260824_002342_initial.down,
    name: '20260824_002342_initial',
  },
  {
    up: migration_20260824_005154_oauth2_proxy_users.up,
    down: migration_20260824_005154_oauth2_proxy_users.down,
    name: '20260824_005154_oauth2_proxy_users'
  },
];
