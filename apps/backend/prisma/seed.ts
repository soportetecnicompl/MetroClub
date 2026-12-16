import { PrismaClient, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const DEFAULT_ADMIN_EMAIL = 'admin@metrocinemas.hn';
const DEFAULT_ADMIN_PASSWORD = 'MetroClub2026!';

async function main() {
  const complex = await prisma.complex.upsert({
    where: { id: 'complex-piloto' },
    update: {},
    create: {
      id: 'complex-piloto',
      name: 'Cinépolis City Mall',
      city: 'Tegucigalpa',
      address: 'City Mall, Tegucigalpa',
    },
  });

  const passwordHash = await bcrypt.hash(DEFAULT_ADMIN_PASSWORD, 10);
  await prisma.user.upsert({
    where: { email: DEFAULT_ADMIN_EMAIL },
    update: {},
    create: {
      name: 'Admin Metrocinemas',
      email: DEFAULT_ADMIN_EMAIL,
      passwordHash,
      role: UserRole.SUPER_ADMIN,
    },
  });

  await prisma.loyaltyRule.upsert({
    where: { id: 'default-rule' },
    update: {},
    create: {
      id: 'default-rule',
      name: 'Regla estándar MetroClub (por visitas)',
      stampsPerVisit: 1,
      pointsPerCurrency: 0, // sin puntos por gasto: el cliente junta visitas, no dinero
      currencyUnit: 10,
      benefitValidityDays: 30,
      lowDemandMaxOccupancyPct: 40,
      purchaseCodeValidityDays: 7,
    },
  });

  // Niveles por visitas acumuladas.
  const tiers = [
    { id: 'tier-bronce', name: 'Bronce', minVisits: 0, color: '#CD7F32', description: 'Al inscribirte' },
    { id: 'tier-plata', name: 'Plata', minVisits: 5, color: '#A8A9AD', description: '5 visitas' },
    { id: 'tier-oro', name: 'Oro', minVisits: 12, color: '#D4AF37', description: '12 visitas' },
  ];
  for (const tier of tiers) {
    // Solo se crean si no existe ya un nivel con ese mínimo (el admin pudo haberlos personalizado).
    const existing = await prisma.tier.findUnique({ where: { minVisits: tier.minVisits } });
    if (!existing) await prisma.tier.create({ data: tier });
  }

  // Beneficios de bajo costo, en especie, que vencen a los 30 días.
  const rewards = [
    {
      id: 'reward-upgrade-combo',
      name: 'Upgrade de combo',
      description: 'Sube tu combo al siguiente tamaño',
      everyNVisits: 5,
      monetaryValue: 15,
      standaloneValue: 40,
    },
    {
      id: 'reward-2x1-martes',
      name: '2x1 en martes',
      description: 'Dos entradas 2D por el precio de una, en funciones de baja demanda',
      tierId: 'tier-plata',
      everyNVisits: 3,
      lowDemandOnly: true,
      allowedWeekdays: [2],
      monetaryValue: 30,
      standaloneValue: 90,
    },
    {
      id: 'reward-preventa',
      name: 'Acceso a preventas',
      description: 'Compra antes que nadie los estrenos grandes',
      tierId: 'tier-oro',
      monetaryValue: 0,
      standaloneValue: 0,
    },
  ];
  for (const reward of rewards) {
    const tierExists = !('tierId' in reward) || (await prisma.tier.findUnique({ where: { id: reward.tierId } }));
    if (!tierExists) continue;
    await prisma.reward.upsert({ where: { id: reward.id }, update: {}, create: reward });
  }

  console.log(`Complejo piloto: ${complex.name} (${complex.id})`);
  console.log(`Admin: ${DEFAULT_ADMIN_EMAIL} / ${DEFAULT_ADMIN_PASSWORD}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
