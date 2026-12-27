import React from 'react';

interface GWFileProps {
    fileRef: React.RefObject<HTMLInputElement | null>;
    onImport: (file: File) => void;
}
const GWFile: React.FC<GWFileProps> = (props) => {
    return (
        <input
            style={{ display: 'none' }}
            type="file"
            ref={props.fileRef}
            onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                    props.onImport(file);
                }
                // The same file can be chosen again, for example after an error.
                e.target.value = '';
            }}
        />
    );
};

export default GWFile;
