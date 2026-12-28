import express from 'express';
import request from 'supertest';

jest.mock('axios', () => ({
    __esModule: true,
    default: { post: jest.fn() },
}));

jest.mock('../src/engine/config', () => ({
    loadConfig: jest.fn(),
}));

const { default: axios } = require('axios');
const { loadConfig } = require('../src/engine/config');
const { vantageMiddleware } = require('../src/sdk/express');

describe('vantageMiddleware', () => {
    const originalMode = process.env.VANTAGE_MODE;

    beforeEach(() => {
        jest.clearAllMocks();

        process.env.VANTAGE_MODE = 'record';
        delete process.env.VANTAGE_RECORD_PORT;

        axios.post.mockResolvedValue({});

        loadConfig.mockReturnValue({
            noise: {
                ignore_paths: ['/health'],
            },
        });
    });

    afterEach(() => {
        if (originalMode === undefined) {
            delete process.env.VANTAGE_MODE;
        } else {
            process.env.VANTAGE_MODE = originalMode;
        }
        delete process.env.VANTAGE_RECORD_PORT;
    });

    function createApp() {
        const app = express();

        app.use(express.json());
        app.use(vantageMiddleware);

        app.post('/items', (req, res) => {
            res.status(201).json({ name: req.body.name });
        });

        app.get('/health', (req, res) => {
            res.status(200).json({ status: 'ok' });
        });

        return app;
    }

    // Allow the queued recording to complete.
    function flushRecording() {
        return new Promise<void>(resolve => setImmediate(resolve));
    }

    it('records request and response details', async () => {
        await request(createApp())
            .post('/items')
            .send({ name: 'Book' });

        await flushRecording();

        expect(axios.post).toHaveBeenCalledTimes(1);

        expect(axios.post).toHaveBeenCalledWith(
            'http://127.0.0.1:6789/record',
            expect.objectContaining({
                request: expect.objectContaining({
                    method: 'POST',
                    path: '/items',
                    body: { name: 'Book' },
                }),
                response: expect.objectContaining({
                    status: 201,
                    body: { name: 'Book' },
                }),
            }),
        );
    });

    it.each([
        ['record_port of the config', undefined, 'http://127.0.0.1:7123/record'],
        ['VANTAGE_RECORD_PORT, over record_port', '7124', 'http://127.0.0.1:7124/record'],
    ])('sends to %s', async (_name, port, url) => {
        loadConfig.mockReturnValue({ record_port: 7123 });
        if (port) process.env.VANTAGE_RECORD_PORT = port;

        await request(createApp()).post('/items').send({ name: 'Book' });
        await flushRecording();

        expect(axios.post).toHaveBeenCalledWith(url, expect.anything());
    });

    it('preserves the original response status and body', async () => {
        const response = await request(createApp())
            .post('/items')
            .send({ name: 'Pen' });

        await flushRecording();

        expect(response.status).toBe(201);
        expect(response.body).toEqual({ name: 'Pen' });
    });

    it('does not record ignored paths', async () => {
        const response = await request(createApp())
            .get('/health');

        await flushRecording();

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ status: 'ok' });
        expect(axios.post).not.toHaveBeenCalled();
    });
});