/* global __ENV, console */
import http from 'k6/http';
import { check, fail } from 'k6';
import exec from 'k6/execution';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const USERS = Number(__ENV.USERS || 100);
// Seconds between two requests of the same user.
const THINK_TIME = Number(__ENV.THINK_TIME || 10);
const RAMP = __ENV.RAMP || '1m';
const HOLD = __ENV.HOLD || '3m';

// Open model: the request rate does not drop when the API slows down.
const RATE = Math.max(1, Math.round(USERS / THINK_TIME));

export const options = {
    setupTimeout: '5m',
    summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
    scenarios: {
        users: {
            executor: 'ramping-arrival-rate',
            startRate: 1,
            timeUnit: '1s',
            preAllocatedVUs: Math.min(RATE, 1000),
            maxVUs: Math.min(
                Math.max(RATE * 5, 50),
                Number(__ENV.MAX_VUS || 5000),
            ),
            stages: [
                { duration: RAMP, target: RATE },
                { duration: HOLD, target: RATE },
                { duration: '30s', target: 0 },
            ],
        },
    },
    thresholds: {
        'http_req_failed{scenario:users}': ['rate<0.01'],
        'http_req_duration{scenario:users}': ['p(95)<500', 'p(99)<1000'],
        dropped_iterations: ['count<1'],
    },
};

const json = { 'Content-Type': 'application/json' };

// Makes the seeded data unique, so the test can run again on the same database.
const RUN = Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .toUpperCase()
    .padStart(4, '0');

function post(path, body, headers, expected) {
    const res = http.post(`${BASE_URL}${path}`, JSON.stringify(body), {
        headers,
    });
    if (res.status !== expected) {
        fail(`setup: POST ${path} returned ${res.status}: ${res.body}`);
    }
    return res.body ? res.json() : null;
}

function cpf(n) {
    const digits = String(100000000 + n)
        .split('')
        .map(Number);
    for (let i = 0; i < 2; i++) {
        const sum = digits.reduce(
            (acc, d, j) => acc + d * (digits.length + 1 - j),
            0,
        );
        digits.push(((sum * 10) % 11) % 10);
    }
    return digits.join('');
}

export function setup() {
    const email = __ENV.ADMIN_EMAIL || 'admin@admin.com';
    const password = __ENV.ADMIN_PASSWORD;
    if (!password) fail('Set ADMIN_PASSWORD (a manager account).');

    // One token shared by all users: login is rate limited to 5/min per IP.
    const { token } = post('/auth/login', { email, password }, json, 200);
    const auth = { ...json, Authorization: `Bearer ${token}` };

    const type = post('/service-types', { name: `Carga ${RUN}` }, auth, 201);
    const services = [];
    for (let i = 0; i < 20; i++) {
        services.push(
            post(
                '/services',
                {
                    name: `Servico ${RUN} ${i}`,
                    priceCents: 10000 + i,
                    serviceTypeId: type.id,
                },
                auth,
                201,
            ).id,
        );
    }

    const parts = [];
    for (let i = 0; i < 100; i++) {
        const partCode = `LOAD-${RUN}-${String(i).padStart(3, '0')}`;
        post(
            '/stock/parts',
            {
                description: `Peca ${i}`,
                partCode,
                quantity: 100,
                unitOfMeasure: 'UNIT',
                unitPriceCents: 1000,
            },
            auth,
            201,
        );
        parts.push(partCode);
    }

    const firstDocument = Math.floor(Math.random() * 800000000);
    const customers = [];
    const vehicles = [];
    for (let i = 0; i < 200; i++) {
        const document = cpf(firstDocument + i);
        post(
            '/customers',
            {
                cpfCnpj: document,
                name: `Cliente ${i}`,
                email: `cliente.${RUN}.${i}@example.com`,
                tel: '11987654321',
            },
            auth,
            201,
        );
        customers.push(document);
        // Mercosul format: 3 letters, digit, letter, 2 digits.
        // A plate left by an earlier run can clash, so try another one.
        let plate;
        let res;
        for (let attempt = 0; attempt < 5; attempt++) {
            const prefix = [...Array(3)]
                .map(() =>
                    String.fromCharCode(65 + Math.floor(Math.random() * 26)),
                )
                .join('');
            plate = `${prefix}${Math.floor(i / 100)}A${String(i % 100).padStart(2, '0')}`;
            res = http.post(
                `${BASE_URL}/vehicles`,
                JSON.stringify({
                    customerId: document,
                    model: 'Civic',
                    year: 2022,
                    brand: 'Honda',
                    color: 'Preto',
                    plate,
                }),
                { headers: auth },
            );
            if (res.status !== 409) break;
            console.warn(`plate ${plate} taken (vehicle ${i})`);
        }
        if (res.status !== 201) {
            fail(`setup: POST /vehicles returned ${res.status}: ${res.body}`);
        }
        const vehicle = res.json();
        vehicles.push({ id: vehicle.id, plate });
    }

    const orders = vehicles.map(
        (vehicle, i) =>
            post(
                '/service-orders',
                {
                    description: 'Barulho ao frear',
                    vehicleId: vehicle.id,
                    serviceIds: [services[i % services.length]],
                },
                auth,
                201,
            ).id,
    );

    console.log(`LOAD_START ${Date.now()}`);
    return { token, customers, vehicles, orders, services, parts };
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

// [weight, name, method, path, body, expected status]. Weights add up to 100.
const mix = [
    [30, 'list orders', 'GET', () => '/service-orders?limit=20'],
    [25, 'get order', 'GET', (d) => `/service-orders/${pick(d.orders)}`],
    [
        10,
        'order history',
        'GET',
        (d) => `/service-orders/${pick(d.orders)}/history`,
    ],
    [10, 'get vehicle', 'GET', (d) => `/vehicles/${pick(d.vehicles).plate}`],
    [10, 'get customer', 'GET', (d) => `/customers/${pick(d.customers)}`],
    [5, 'list services', 'GET', () => '/services'],
    [3, 'list parts', 'GET', () => '/stock/parts'],
    [
        5,
        'create order',
        'POST',
        () => '/service-orders',
        (d) => ({
            description: 'Revisao',
            vehicleId: pick(d.vehicles).id,
            serviceIds: [pick(d.services)],
        }),
        201,
    ],
    [
        2,
        'stock entry',
        'POST',
        () => '/stock/entries',
        (d) => ({ partCode: pick(d.parts), quantity: 1 }),
        200,
    ],
];

export default function (data) {
    let roll = Math.random() * 100;
    const [, name, method, path, body, expected = 200] =
        mix.find(([weight]) => (roll -= weight) < 0) || mix[0];

    const headers = { Authorization: `Bearer ${data.token}` };
    if (body) headers['Content-Type'] = 'application/json';

    const res = http.request(
        method,
        `${BASE_URL}${path(data)}`,
        body ? JSON.stringify(body(data)) : null,
        {
            headers,
            tags: { name },
            responseCallback: http.expectedStatuses(expected),
            timeout: '10s',
        },
    );
    check(res, { [`${name}: ${expected}`]: (r) => r.status === expected });

    if (exec.vu.iterationInScenario === 0 && res.status === 401) {
        exec.test.abort('Token rejected');
    }
}
