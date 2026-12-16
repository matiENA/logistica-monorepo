/**
 * Configuración centralizada de tenant / terminal (costura SaaS Multi-Tenant).
 * Hoy usa defaults estáticos; al sumar clientes SaaS se hidrata desde /verify o subdominio.
 */
export interface TenantUiConfig {
  brandName: string;
  plateFormat: 'AR_MERCOSUR' | 'GENERIC_CODE';
  autoScrollTv: boolean;
}

export const TENANT_UI_CONFIG: TenantUiConfig = {
  brandName: 'Flowsite',
  plateFormat: 'AR_MERCOSUR',
  // Apagado en PCs estándar de oficina (0 loops rAF en reposo).
  autoScrollTv: false,
};
