import { getMetadataArgsStorage } from 'typeorm';
import { AuthRefreshTokenEntity } from './auth-refresh-token.entity.js';

describe('AuthRefreshTokenEntity', () => {
    it('should map opaque package identifiers to PostgreSQL text columns', () => {
        // GIVEN: TypeORM metadata for the refresh token entity.
        const columns = getMetadataArgsStorage().columns.filter(
            (column) => column.target === AuthRefreshTokenEntity,
        );

        // WHEN: Read the database types for family and user identifiers.
        const identifierTypes = columns
            .filter((column) =>
                ['familyId', 'userId'].includes(column.propertyName),
            )
            .map((column) => column.options.type);

        // THEN: Both package IDs can store UUIDs and opaque strings consistently with migrations.
        expect(identifierTypes).toEqual(['text', 'text']);
    });
});
