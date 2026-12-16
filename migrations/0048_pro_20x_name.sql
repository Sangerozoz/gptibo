UPDATE catalog_plans SET name='Pro 20×', version=version+1, updated_at=unixepoch()*1000
WHERE id='pro-20x' AND name='Pro 10×';
