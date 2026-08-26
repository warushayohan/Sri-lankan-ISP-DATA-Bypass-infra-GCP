#!/usr/bin/env bash
# ==============================================================================
# Script: HashiCorp Vault Bootstrap & Configuration for VPN Platform
# ==============================================================================
set -euo pipefail

VAULT_ADDR="${VAULT_ADDR:-http://127.0.0.1:8200}"
VAULT_TOKEN="${VAULT_TOKEN:-root}"

export VAULT_ADDR VAULT_TOKEN

echo "==> Configuring HashiCorp Vault at ${VAULT_ADDR}..."

# 1. Enable KV v2 Secrets Engine for WireGuard Keys
if ! vault secrets list | grep -q "^secret/"; then
  echo "--> Enabling KV v2 engine at secret/..."
  vault secrets enable -path=secret -version=2 kv
else
  echo "--> KV v2 engine already enabled at secret/"
fi

# 2. Enable Transit Engine for Key Encryption / Derivation
if ! vault secrets list | grep -q "^transit/"; then
  echo "--> Enabling Transit engine at transit/..."
  vault secrets enable transit
  vault write -f transit/keys/wg-keys type=rsa-4096
else
  echo "--> Transit engine already enabled at transit/"
fi

# 3. Enable Database Secrets Engine for PostgreSQL Dynamic Credentials
if ! vault secrets list | grep -q "^database/"; then
  echo "--> Enabling Database secrets engine..."
  vault secrets enable database

  echo "--> Configuring PostgreSQL connection in Vault..."
  vault write database/config/postgres \
      plugin_name=postgresql-database-plugin \
      allowed_roles="vpn-backend-role" \
      connection_url="postgresql://{{username}}:{{password}}@postgres:5432/vpndb?sslmode=disable" \
      username="postgres_admin" \
      password="secure_admin_password"

  echo "--> Creating dynamic role 'vpn-backend-role'..."
  vault write database/roles/vpn-backend-role \
      db_name=postgres \
      creation_statements="CREATE ROLE \"{{name}}\" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'; \
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO \"{{name}}\"; \
          GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO \"{{name}}\";" \
      default_ttl="1h" \
      max_ttl="24h"
else
  echo "--> Database secrets engine already enabled."
fi

# 4. Enable AppRole Authentication
if ! vault auth list | grep -q "^approle/"; then
  echo "--> Enabling AppRole auth method..."
  vault auth enable approle
fi

# 5. Write Policy & Bind AppRole for Backend Microservices
echo "--> Applying vpn-backend policy..."
vault policy write vpn-backend vault/config/vault-policy.hcl

echo "--> Creating AppRole for vpn-backend..."
vault write auth/approle/role/vpn-backend \
    secret_id_ttl=0 \
    token_num_uses=0 \
    token_ttl=1h \
    token_max_ttl=24h \
    secret_id_num_uses=0 \
    token_policies="vpn-backend"

# 6. Seed initial master auth secret (JWT Secret)
echo "--> Seeding JWT and API secrets in KV..."
vault kv put secret/vpn/auth/jwt \
    secret_key="$(openssl rand -hex 32)" \
    issuer="vpn.telecom.service"

echo "==> Vault configuration completed successfully!"
echo "To fetch AppRole credentials:"
echo "  RoleID:   vault read -format=json auth/approle/role/vpn-backend/role-id | jq -r .data.role_id"
echo "  SecretID: vault write -f -format=json auth/approle/role/vpn-backend/secret-id | jq -r .data.secret_id"
