const express = require('express');
const axios = require('axios');
require('dotenv').config();

const app = express();

// MIDDLEWARE CRÍTICO: Parsear JSON - debe estar ANTES de las rutas
app.use(express.json());

// Configuración
const TENANT_ID = 'ab9c7555-3ba5-4b57-bbf8-6c7e7f344178';
const COURT_MAP = {
    "1": "085e3c35-0efd-4887-9a0e-011e9985a762",
    "6": "70a53228-79ca-439f-ac2c-3d46e8c85085",
    "7": "51a3690e-9ea8-4d7a-97bc-17527749f046"
};

const BROWSER_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'x-requested-with': 'com.playtomic.manager 1.253.0+0c60076',
    'Origin': 'https://manager.playtomic.io',
    'Referer': 'https://manager.playtomic.io/'
};

/**
 * 🔑 Login: Actualizado a v3 con Roles específicos
 */
async function getAuthToken() {
    try {
        console.log("--- 🔑 Intentando login en v3 con Roles ---");
        
        const url = 'https://api.playtomic.io/v3/auth/login'; 
        
        const payload = {
            email: process.env.PLAYTOMIC_EMAIL,
            password: process.env.PLAYTOMIC_PASSWORD,
            requested_user_roles: [
                "ROLE_TENANT_MANAGER", 
                "ROLE_ACTIVITY_MANAGER", 
                "ROLE_ORGANIZATION_MANAGER", 
                "ROLE_ORGANIZATION_OWNER"
            ]
        };

        const response = await axios.post(url, payload, {
            headers: { ...BROWSER_HEADERS, 'Content-Type': 'application/json' }
        });
        
        console.log("✅ LOGIN EXITOSO");
        return response.data.access_token;

    } catch (error) {
        const status = error.response?.status || 'Error de Conexión';
        const data = error.response?.data || error.message;
        console.error("❌ ERROR EN LOGIN:", status, data);
        throw new Error("Fallo en la autenticación. Revisa el payload de login.");
    }
}

// 📌 RUTA DE PRUEBA
app.get('/test', (req, res) => {
    res.json({ 
        ok: true, 
        message: 'Servidor funcionando',
        timestamp: new Date().toISOString()
    });
});

// 🎾 RUTA PRINCIPAL DE RESERVA
app.post('/api/intercom/book-court', async (req, res) => {
    try {
        console.log("📥 Petición recibida en /api/intercom/book-court");
        console.log("📦 Body recibido:", req.body);
        
        const { court_number, start_date, duration = 60 } = req.body;
        
        // Validación
        if (!court_number || !start_date) {
            return res.status(400).json({ 
                ok: false, 
                error: "Faltan parámetros: court_number y start_date son requeridos" 
            });
        }
        
        const resource_id = COURT_MAP[court_number];
        if (!resource_id) {
            return res.status(400).json({ 
                ok: false, 
                error: `Cancha ${court_number} no configurada` 
            });
        }

        console.log("🔑 Obteniendo token de autenticación...");
        const token = await getAuthToken();
        console.log("✅ Token obtenido exitosamente");

        const start = new Date(start_date);
        const end = new Date(start.getTime() + (duration * 60 * 1000));
        
        const formatPlaytomicDate = (date) => {
            return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
        };

        const guestId = `guest:${Date.now()}:${Math.random().toString(16).substring(2, 10)}`;

        const payload = {
            visibility: "HIDDEN",
            is_playtomic_managed: false,
            max_players_per_team: 2,
            description: null,
            end_date: formatPlaytomicDate(end),
            private_notes: null,
            registration_info: {
                payment_type: "SINGLE_PAYER"
            },
            registrations: [
                { merchant_player_id: guestId, name: "Jugador 1" },
                {}, {}
            ],
            resource_id: resource_id,
            sport_id: "PADEL",
            start_date: formatPlaytomicDate(start),
            tenant_id: TENANT_ID
        };

        console.log("--- 🚀 Enviando reserva a Playtomic ---");
        console.log(JSON.stringify(payload, null, 2));

        // Intentar diferentes endpoints
        let response;
        let usedEndpoint = '';
        
        const endpoints = [
            'https://api.playtomic.io/matches',
            'https://api.playtomic.io/v3/matches',
            'https://api.playtomic.io/v1/matches'
        ];

        for (const endpoint of endpoints) {
            try {
                console.log(`🔗 Intentando con: ${endpoint}`);
                response = await axios.post(endpoint, payload, {
                    headers: {
                        ...BROWSER_HEADERS,
                        'Authorization': `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    },
                    timeout: 10000
                });
                usedEndpoint = endpoint;
                console.log(`✅ Éxito con: ${endpoint}`);
                break;
            } catch (err) {
                console.log(`❌ Falló con ${endpoint}:`, err.response?.status || err.message);
                if (endpoint === endpoints[endpoints.length - 1]) {
                    throw err; // Lanzar el último error
                }
            }
        }

        console.log("🎉 ¡RESERVA EXITOSA!");
        console.log("📋 ID de la reserva:", response.data.match_id);
        console.log("🔗 Endpoint usado:", usedEndpoint);

        res.status(200).json({ 
            ok: true, 
            match_id: response.data.match_id,
            endpoint: usedEndpoint,
            message: "Reserva creada exitosamente"
        });

    } catch (error) {
        console.error("❌ Error en la reserva:", error.message);
        
        const errorResponse = {
            ok: false,
            error: error.message,
            endpoint_error: 'Error de comunicación con Playtomic'
        };
        
        if (error.response) {
            console.error("📊 Detalles de error:", {
                status: error.response.status,
                data: error.response.data,
                headers: error.response.headers
            });
            
            errorResponse.status = error.response.status;
            errorResponse.details = error.response.data;
        }
        
        res.status(error.response?.status || 500).json(errorResponse);
    }
});

// 📍 RUTA 404 (debe ir al final)
app.use((req, res) => {
    console.log(`⚠️  Ruta no encontrada: ${req.method} ${req.url}`);
    res.status(404).json({ 
        ok: false, 
        error: "Ruta no encontrada",
        path: req.url,
        method: req.method,
        available_routes: [
            "GET /test",
            "POST /api/intercom/book-court"
        ]
    });
});

// 🚀 INICIAR SERVIDOR
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`========================================`);
    console.log(`🚀 Servidor Express iniciado en puerto ${PORT}`);
    console.log(`📌 URL local: http://localhost:${PORT}`);
    console.log(`📌 Rutas disponibles:`);
    console.log(`   GET  http://localhost:${PORT}/test`);
    console.log(`   POST http://localhost:${PORT}/api/intercom/book-court`);
    console.log(`========================================`);
});