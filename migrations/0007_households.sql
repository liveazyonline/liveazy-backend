-- Households: residents add and remove people in their flats (modules/households).

-- A flat has at most one tenant, so two owners adding a tenant at once can't both succeed.
CREATE UNIQUE INDEX memberships_one_tenant_per_flat ON memberships (flat_id) WHERE role = 'tenant';
